"""Actual LiveKit microphone-to-STT worker; no production activation here.

Run only in an authorized server-side agent environment with explicit dispatch,
a verified private authorization/persistence gateway, and approved quotas.
There is intentionally no automatic dispatch, synthetic transcript, local
transcript file, browser API key, or LLM/TTS component.
"""
import asyncio
import logging
import time
import uuid

import aiohttp
from livekit import rtc
from livekit.agents import AgentServer, AutoSubscribe, JobContext, cli, inference, stt
from caption_contract import (CaptureContext, TOPIC, remaining_lease,
                              track_scope, validate_final_text)
from caption_gateway import TrustedGateway

LOG = logging.getLogger("convay-caption-worker")
server = AgentServer()
MODEL = "speechmatics/linden-1"  # documented en and bn real-time STT


@server.rtc_session(agent_name="convay-captions")
async def entrypoint(ctx: JobContext):
    # Reject automatic or malformed job metadata before joining a room.
    try:
        context = CaptureContext.from_dispatch(ctx.job.metadata, ctx.job.room.name, ctx.job.id)
    except (ValueError, TypeError, AttributeError):
        LOG.warning("Rejected invalid caption dispatch")
        return

    stop = asyncio.Event()
    tasks = set()
    tracks = {}
    pending = set()

    def supervise(coro):
        task = asyncio.create_task(coro)
        tasks.add(task)
        def finished(item):
            tasks.discard(item)
            if not item.cancelled() and item.exception() is not None:
                # Do not log provider payload, speech or gateway secrets.
                LOG.warning("Caption operation terminated")
        task.add_done_callback(finished)
        return task

    async with aiohttp.ClientSession(
        timeout=aiohttp.ClientTimeout(total=3), trust_env=False
    ) as http:
        gateway = TrustedGateway(http)
        try:
            room_deadline = await gateway.authorize(context)
        except Exception:
            LOG.warning("Caption room authorization denied")
            return

        connected_room_verified = False

        def require_room():
            if stop.is_set() or not connected_room_verified or ctx.room.name != context.room_name:
                raise PermissionError("Caption room stopped")
            return remaining_lease(room_deadline)

        async def subscribe_if_allowed(publication, participant):
            if publication.kind != rtc.TrackKind.KIND_AUDIO or publication.source != rtc.TrackSource.SOURCE_MICROPHONE:
                return
            sid = publication.sid
            if sid in pending or sid in tracks:
                return
            pending.add(sid)
            try:
                scope = track_scope(participant.identity, sid)
                require_room()
                track_deadline = await gateway.authorize(context, scope)
                require_room()
                remaining_lease(room_deadline, track_deadline)
                publication.set_subscribed(True)
            except Exception:
                publication.set_subscribed(False)
            finally:
                pending.discard(sid)

        async def transcribe(track, publication, participant):
            scope = track_scope(participant.identity, publication.sid)
            # A subscription callback alone is not permission to process speech.
            require_room()
            deadline = await gateway.authorize(context, scope)
            require_room()
            remaining_lease(room_deadline, deadline)
            audio = rtc.AudioStream(track, sample_rate=16000, num_channels=1)
            model = inference.STT(model=MODEL, language=context.language)
            try:
                async with model.stream() as speech:
                    async def feed_audio():
                        nonlocal deadline
                        try:
                            async for item in audio:
                                if stop.is_set():
                                    break
                                require_room()
                                if time.monotonic() >= deadline - 0.75:
                                    deadline = await gateway.authorize(context, scope)
                                # A stop may arrive while authorization is in flight.
                                require_room()
                                remaining_lease(room_deadline, deadline)
                                speech.push_frame(item.frame)
                        finally:
                            speech.end_input()

                    async def receive_final():
                        async for event in speech:
                            if stop.is_set():
                                return
                            if event.type != stt.SpeechEventType.FINAL_TRANSCRIPT or not event.alternatives:
                                continue
                            text = validate_final_text(event.alternatives[0].text)
                            segment_id = str(uuid.uuid4())
                            # Durable SQL acknowledgement must precede delivery.
                            # The gateway also rechecks current consent, track,
                            # session and the recipient list at append time.
                            require_room()
                            remaining_lease(room_deadline, deadline)
                            recipients, delivery_deadline = await gateway.append_final(
                                context, scope, segment_id, text,
                            )
                            if recipients:
                                # Even a successful SQL append cannot authorize
                                # delivery after any scope expired in flight.
                                require_room()
                                send_window = remaining_lease(room_deadline, deadline, delivery_deadline)
                                async with asyncio.timeout(send_window):
                                    require_room()
                                    remaining_lease(room_deadline, deadline, delivery_deadline)
                                    await ctx.room.local_participant.send_text(
                                        text, destination_identities=recipients, topic=TOPIC,
                                        attributes={
                                            "capture_id": context.capture_id,
                                            "session_id": context.session_id,
                                            "speaker_identity": scope["speakerIdentity"],
                                            "track_sid": scope["trackSid"],
                                            "segment_id": segment_id,
                                            "language": context.language,
                                            "final": "true",
                                        },
                                    )
                    pump = asyncio.create_task(feed_audio())
                    consume = asyncio.create_task(receive_final())
                    try:
                        done, _ = await asyncio.wait((pump, consume), return_when=asyncio.FIRST_COMPLETED)
                        for item in done:
                            item.result()
                        if pump in done and not consume.done():
                            # Bounded drain of final provider events after track
                            # end; append still requires current authorization.
                            await asyncio.wait_for(consume, timeout=3)
                    finally:
                        for item in (pump, consume):
                            if not item.done():
                                item.cancel()
                        await asyncio.gather(pump, consume, return_exceptions=True)
            finally:
                await audio.aclose()
                await model.aclose()

        async def run_track(track, publication, participant):
            sid = publication.sid
            try:
                if publication.kind == rtc.TrackKind.KIND_AUDIO and publication.source == rtc.TrackSource.SOURCE_MICROPHONE:
                    await transcribe(track, publication, participant)
            finally:
                tracks.pop(sid, None)
                publication.set_subscribed(False)

        @ctx.room.on("track_published")
        def published(publication, participant):
            supervise(subscribe_if_allowed(publication, participant))

        @ctx.room.on("track_subscribed")
        def subscribed(track, publication, participant):
            if publication.sid not in tracks:
                tracks[publication.sid] = supervise(run_track(track, publication, participant))

        @ctx.room.on("track_unsubscribed")
        def unsubscribed(_track, publication, _participant):
            task = tracks.get(publication.sid)
            if task:
                task.cancel()

        @ctx.room.on("disconnected")
        def disconnected(*_args):
            stop.set()

        async def monitor_room():
            nonlocal room_deadline
            while not stop.is_set():
                try:
                    # Start refreshing before the prior authorization expires.
                    # A room with a very short grant is never treated as active
                    # past its actual current lease.
                    delay = min(2.0, max(0.001, require_room() - 0.75))
                    try:
                        await asyncio.wait_for(stop.wait(), timeout=delay)
                        return
                    except asyncio.TimeoutError:
                        pass
                    prior = room_deadline
                    renewed = await gateway.authorize(context)
                    if stop.is_set():
                        return
                    remaining_lease(prior, renewed)
                    room_deadline = renewed
                except Exception:
                    stop.set()
                    return

        try:
            # Do not subscribe to room audio automatically. Every microphone
            # publication requires its own current server authorization.
            await ctx.connect(auto_subscribe=AutoSubscribe.SUBSCRIBE_NONE)
            if ctx.room.name != context.room_name:
                raise PermissionError("Connected to a different caption room")
            # Joining may take longer than the first grant. Obtain new proof
            # after connecting before subscribing to any microphone.
            if stop.is_set():
                return
            room_deadline = await gateway.authorize(context)
            connected_room_verified = True
            require_room()
            supervise(monitor_room())
            for participant in ctx.room.remote_participants.values():
                for publication in participant.track_publications.values():
                    supervise(subscribe_if_allowed(publication, participant))
            await stop.wait()
        finally:
            stop.set()
            remaining = list(tasks)
            for task in remaining:
                task.cancel()
            await asyncio.gather(*remaining, return_exceptions=True)
            await ctx.room.disconnect()


if __name__ == "__main__":
    cli.run_app(server)
