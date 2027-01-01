"""Bounded, service-only HTTP contract for the staged LM-05 worker.

No LiveKit dependency here: the exact gateway transport and authorization
expiry can be tested without credentials, media, or a provider connection.
"""
import json
import os
import re
import time

from caption_contract import authorized_recipients, lease_deadline, validate_final_text

MAX_RESPONSE_BYTES = 32768


def _unique_fields(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("Duplicate caption gateway response field")
        result[key] = value
    return result


class TrustedGateway:
    def __init__(self, http):
        project = os.environ.get("CONVAY_SUPABASE_PROJECT_REF", "")
        if not re.fullmatch(r"[a-z0-9]{20}", project):
            raise RuntimeError("Authorized Convay project is not configured")
        self.url = f"https://{project}.supabase.co/functions/v1/convay-caption-control"
        self.token = os.environ.get("CONVAY_CAPTION_WORKER_TOKEN", "")
        if len(self.token) < 32:
            raise RuntimeError("Authorized caption worker is not configured")
        self.http = http

    async def _request(self, action, context, track=None, **extra):
        body = context.body() | (track or {}) | extra | {"action": action}
        # Anchor the lease before the HTTP request, not after reading its body.
        started = time.monotonic()
        async with self.http.post(
            self.url, json=body,
            headers={"Authorization": "Bearer " + self.token},
            allow_redirects=False,
        ) as response:
            if response.status != 200:
                raise PermissionError("Caption gateway rejected operation")
            if response.content_length is not None and response.content_length > MAX_RESPONSE_BYTES:
                raise PermissionError("Invalid caption gateway response")
            # Content-Length is optional and may represent compressed bytes.
            # Bound actual decoded bytes even for chunked responses.
            payload = bytearray()
            async for chunk in response.content.iter_chunked(4096):
                payload.extend(chunk)
                if len(payload) > MAX_RESPONSE_BYTES:
                    raise PermissionError("Invalid caption gateway response")
            try:
                result = json.loads(payload.decode("utf-8"), object_pairs_hook=_unique_fields)
            except (ValueError, UnicodeError):
                raise PermissionError("Invalid caption gateway response") from None
            if not isinstance(result, dict):
                raise PermissionError("Invalid caption gateway response")
            return result, started

    async def authorize(self, context, track=None):
        result, started = await self._request("authorize", context, track)
        return lease_deadline(context, result, track, request_started=started)

    async def append_final(self, context, track, segment_id, text):
        result, started = await self._request(
            "append-final", context, track,
            segmentId=segment_id, text=validate_final_text(text),
        )
        # Persisted acknowledgement AND explicit delivery lease required.
        # A delayed ACK, unknown scope, revoked consent or absent recipient
        # authorization may never cause a caption to be sent.
        recipients = authorized_recipients(context, track, segment_id, result)
        deadline = lease_deadline(context, result, track, request_started=started)
        return recipients, deadline
