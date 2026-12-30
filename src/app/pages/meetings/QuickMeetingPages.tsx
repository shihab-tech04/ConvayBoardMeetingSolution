import React from "react";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent } from "react";
import { useLocation, useNavigate, useParams } from "react-router";
import { Copy, DoorOpen, Link2, Lock, Mic, MicOff, Monitor, MonitorOff, PhoneOff, RotateCcw, ShieldOff, Unlock, Users, Video, VideoOff } from "lucide-react";
import { FullScreenWorkspaceShell } from "../../components/shared/FullScreenWorkspaceShell";
import { PrimaryButton } from "../../components/buttons/PrimaryButton";
import { SecondaryButton } from "../../components/buttons/SecondaryButton";
import { SConfirmModal } from "../../components/modals/SConfirmModal";
import { LiveMeetingMedia } from "./LiveMeetingMedia";
import { MeetingDockButton } from "./MeetingDockButton";
import { MeetingViewModeButton } from "./MeetingViewModeButton";
import { quickGuestShareUrl, quickMeetingApi, type QuickMeetingState } from "../../services/quickMeetingApi";
import { rememberQuickGuestShareToken, resolveQuickGuestSessionId, resolveQuickGuestShareToken } from "./quickGuestSession";
import { useQuickMeetingCopy } from "./quickMeetingCopy";

const cardStyle: CSSProperties = {
  background: "var(--color-surface)",
  border: "1px solid var(--color-border)",
  borderRadius: "var(--radius-lg)",
  boxShadow: "var(--shadow-sm)",
};

function displayError(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? error.message : fallback;
}

export function QuickMeetingLaunchPage() {
  const t = useQuickMeetingCopy();
  const navigate = useNavigate();
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const creating = useRef(false);
  const requestId = useRef<string | null>(null);

  function creationRequestId() {
    if (requestId.current) return requestId.current;
    try { requestId.current = window.sessionStorage.getItem("convay.quick.create-request"); } catch { /* Storage may be unavailable. */ }
    if (!requestId.current || !/^[0-9a-f-]{36}$/i.test(requestId.current)) requestId.current = crypto.randomUUID();
    try { window.sessionStorage.setItem("convay.quick.create-request", requestId.current); } catch { /* Keep the in-memory request ID. */ }
    return requestId.current;
  }

  async function createQuickMeeting(event: FormEvent) {
    event.preventDefault();
    if (creating.current) return;
    creating.current = true;
    setBusy(true);
    setError("");
    try {
      const created = await quickMeetingApi.create(title.trim() || undefined, creationRequestId());
      try { window.sessionStorage.removeItem("convay.quick.create-request"); } catch { /* Storage may be unavailable. */ }
      requestId.current = null;
      navigate(`/meetings/quick-meeting/${created.meetingId}`, {
        state: { shareUrl: created.shareToken ? quickGuestShareUrl(created.shareToken) : "" },
      });
    } catch (cause) {
      setError(displayError(cause, "Unable to create a quick meeting. Try again."));
    } finally { creating.current = false; setBusy(false); }
  }

  return <section className="table-page qm-launch" aria-labelledby="qm-launch-title">
    <div className="qm-launch__card" style={cardStyle}>
      <div className="qm-launch__icon" aria-hidden="true"><Video size={22} /></div>
      <h1 id="qm-launch-title">{t("Quick Meeting")}</h1>
      <p>{t("Start an instant online meeting and share a secure guest link. Quick Meetings are separate from Convay board governance records.")}</p>
      <form onSubmit={createQuickMeeting} className="qm-form">
        <label htmlFor="qm-title">{t("Meeting name")} <span>{t("(optional)")}</span></label>
        <input id="qm-title" className="qm-input" value={title} maxLength={80} onChange={event => setTitle(event.target.value)} placeholder={t("Quick Meeting")} />
        {error && <p className="qm-error" role="alert">{t(error)}</p>}
        <PrimaryButton type="submit" leadingIcon={Video} loading={busy} loadingText={t("Creating meeting…")}>{t("Start Quick Meeting")}</PrimaryButton>
      </form>
    </div>
  </section>;
}

export function QuickMeetingHostPage() {
  const t = useQuickMeetingCopy();
  const { quickMeetingId = "" } = useParams<{ quickMeetingId: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const routeState = location.state as { shareUrl?: string } | null;
  const [meeting, setMeeting] = useState<QuickMeetingState | null>(null);
  const [shareUrl, setShareUrl] = useState(routeState?.shareUrl ?? "");
  const [micOn, setMicOn] = useState(false);
  const [camOn, setCamOn] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [viewMode, setViewMode] = useState<"speaker" | "gallery">("gallery");
  const [mediaVisible, setMediaVisible] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [copyLabel, setCopyLabel] = useState("Copy link");
  const [confirmation, setConfirmation] = useState<{ title: string; message: string; label: string; action: () => void } | null>(null);
  const [participants, setParticipants] = useState<Array<{ identity: string; name: string; isLocal: boolean }>>([]);
  const stateRequest = useRef(0);
  const stateControllers = useRef(new Set<AbortController>());

  const refreshState = useCallback(async () => {
    if (!quickMeetingId) return;
    const current = ++stateRequest.current;
    const controller = new AbortController();
    stateControllers.current.add(controller);
    let timeout: number | undefined;
    let timedOut = false;
    try {
      const state = await Promise.race([
        quickMeetingApi.state(quickMeetingId, controller.signal),
        new Promise<never>((_resolve, reject) => {
          timeout = window.setTimeout(() => {
            timedOut = true;
            controller.abort();
            reject(new Error("Meeting status could not be refreshed. Try again."));
          }, 15_000);
        }),
      ]);
      if (stateRequest.current === current) {
        setMeeting(state);
        if (state.status === "ended" || !state.shareLink?.available) setShareUrl("");
      }
    } catch (cause) {
      if (stateRequest.current === current) setError(timedOut
        ? "Meeting status could not be refreshed. Try again."
        : displayError(cause, "Meeting status could not be refreshed."));
    } finally {
      if (timeout !== undefined) window.clearTimeout(timeout);
      stateControllers.current.delete(controller);
    }
  }, [quickMeetingId]);

  useEffect(() => {
    let stopped = false;
    let timer: number | undefined;
    const poll = async () => {
      if (stateControllers.current.size === 0) await refreshState();
      if (!stopped) timer = window.setTimeout(() => { void poll(); }, 5000);
    };
    void poll();
    return () => {
      stopped = true;
      if (timer !== undefined) window.clearTimeout(timer);
      stateRequest.current++;
      for (const controller of stateControllers.current) controller.abort();
      stateControllers.current.clear();
    };
  }, [refreshState]);

  const requestAdmission = useCallback((id: string) => quickMeetingApi.hostJoin(id), []);
  const confirmPresence = useCallback(async () => {
    const result = await quickMeetingApi.confirmHostJoin(quickMeetingId);
    if (result.confirmed !== true) throw new Error("Meeting attendance could not be confirmed.");
    // Roster refresh is independent of the server's attendance confirmation.
    // A slow refresh must not make an already-confirmed host connection time out.
    void refreshState();
  }, [quickMeetingId, refreshState]);
  const onPresence = useCallback((connected: boolean, identity?: string) => {
    if (connected || !identity) return;
    void quickMeetingApi.hostLeave(quickMeetingId).then(() => refreshState()).catch(() => { /* State polling reconciles departure. */ });
  }, [quickMeetingId, refreshState]);
  const onParticipants = useCallback((next: Array<{ identity: string; name: string; isLocal: boolean }>) => setParticipants(next), []);

  async function copyLink() {
    if (!shareUrl) return;
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopyLabel("Copied");
      setNotice("Secure guest link copied.");
      window.setTimeout(() => setCopyLabel("Copy link"), 1800);
    } catch { setError("Your browser blocked clipboard access. Select and copy the link from the field."); }
  }

  async function shareLink() {
    if (!shareUrl) return;
    if (navigator.share) {
      try { await navigator.share({ title: meeting?.title || "Convay Quick Meeting", url: shareUrl }); }
      catch (cause) { if (!(cause instanceof DOMException && cause.name === "AbortError")) setError("The link could not be shared from this browser."); }
    } else await copyLink();
  }

  async function rotateLink() {
    if (!quickMeetingId) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const result = await quickMeetingApi.rotateLink(quickMeetingId);
      setShareUrl(quickGuestShareUrl(result.shareToken));
      setNotice(result.guestCleanupConfirmed
        ? "A new link is ready. The previous link was revoked and its guests were disconnected."
        : "A new link is ready and the previous link is revoked. Check the participant list; one or more existing guests could not be confirmed disconnected.");
      await refreshState();
    } catch (cause) { setError(displayError(cause, "A new share link could not be created.")); }
    finally { setBusy(false); }
  }

  async function revokeLink() {
    if (!quickMeetingId) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const result = await quickMeetingApi.revokeLink(quickMeetingId);
      setShareUrl("");
      setNotice(result.guestCleanupConfirmed
        ? "The guest link was revoked and guests were disconnected."
        : "The guest link was revoked. Check the participant list; one or more guest disconnections could not be confirmed.");
      await refreshState();
    } catch (cause) { setError(displayError(cause, "The guest link could not be revoked.")); }
    finally { setBusy(false); }
  }

  async function setLocked(locked: boolean) {
    if (!quickMeetingId) return;
    setBusy(true); setError("");
    try {
      await quickMeetingApi.setAdmissionLocked(quickMeetingId, locked);
      await refreshState();
      setNotice(locked ? "New guest admissions are paused. Existing guests can reconnect." : "Guests can join through the active link again.");
    } catch (cause) { setError(displayError(cause, "Guest admission could not be changed.")); }
    finally { setBusy(false); }
  }

  async function removeGuest(identity: string, name: string) {
    try {
      const result = await quickMeetingApi.removeGuest(quickMeetingId, identity);
      setNotice(result.cleanupConfirmed ? "Guest removed and disconnected." : "Guest access was removed. LiveKit could not confirm disconnection.");
      await refreshState();
    }
    catch (cause) { setError(displayError(cause, "The guest could not be removed.")); }
  }

  async function endMeeting() {
    setBusy(true); setError("");
    try {
      const result = await quickMeetingApi.end(quickMeetingId);
      setMeeting(current => current ? { ...current, status: "ended" } : current);
      setShareUrl("");
      setNotice(result.cleanupConfirmed
        ? "Quick Meeting ended and LiveKit confirmed the room is empty."
        : "Quick Meeting ended, but LiveKit could not confirm that every participant disconnected.");
      await refreshState();
    } catch (cause) { setError(displayError(cause, "The meeting could not be ended.")); }
    finally { setBusy(false); }
  }

  const onClose = useCallback(() => {
    setMediaVisible(false);
    navigate("/meetings/quick-meeting");
  }, [navigate]);

  if (!quickMeetingId) return <section className="table-page" role="alert"><h1>{t("Quick Meeting unavailable")}</h1></section>;
  const meetingEnded = meeting?.status === "ended";

  return <FullScreenWorkspaceShell open title={t("Quick Meeting")} onClose={onClose} confirmOnClose={t("Leave this Quick Meeting? It will remain open for other participants.")}>
    <div className="qm-workspace">
      <header className="qm-workspace__header">
        <div className="qm-workspace__title">
          <span className="qm-workspace__mark" aria-hidden="true"><Video size={18} /></span>
          <div><h1>{meeting?.title || t("Quick Meeting")}</h1><p>{t(meeting?.status === "ended" ? "Meeting ended" : meeting ? "Quick Meeting · Guest link" : "Verifying meeting…")}</p></div>
        </div>
        <div className="qm-workspace__header-actions">
          {meeting?.status !== "ended" && <SecondaryButton leadingIcon={DoorOpen} onClick={() => { setMediaVisible(false); }}>{t("Leave")}</SecondaryButton>}
          <button className="qm-icon-button" type="button" onClick={onClose} aria-label={t("Close quick meeting")}>×</button>
        </div>
      </header>

      <div className="qm-workspace__body">
        <main className="qm-media-panel">
          {meeting?.status === "ended" ? <div className="qm-state-card" style={cardStyle}><h2>{t("This Quick Meeting has ended")}</h2><p>{t("Guest links are no longer valid.")}</p><PrimaryButton onClick={() => navigate("/meetings/quick-meeting")}>{t("Start another meeting")}</PrimaryButton></div>
          : meeting && mediaVisible ? <>
            <div className="qm-viewbar" role="group" aria-label={t("Meeting view")}>
              <MeetingViewModeButton label={t("Speaker")} active={viewMode === "speaker"} onClick={() => setViewMode("speaker")} />
              <MeetingViewModeButton label={t("Gallery")} active={viewMode === "gallery"} onClick={() => setViewMode("gallery")} />
            </div>
            <LiveMeetingMedia
              meetingId={quickMeetingId} layout={viewMode} micOn={micOn} camOn={camOn} sharing={sharing}
              onMicChange={setMicOn} onCamChange={setCamOn} onSharingChange={setSharing}
              requestAdmission={requestAdmission} onPresence={onPresence} confirmPresence={confirmPresence} onParticipants={onParticipants} translate={t}
            />
            <div className="qm-media-controls qm-meeting-dock" role="toolbar" aria-label={t("Quick meeting media controls")}>
              <MeetingDockButton active={micOn} danger={!micOn} pressed={micOn} onClick={() => setMicOn(value => !value)} ariaLabel={t(micOn ? "Mute microphone" : "Unmute microphone")} label={t(micOn ? "Mute" : "Unmute")}>{micOn ? <Mic size={18} /> : <MicOff size={18} />}</MeetingDockButton>
              <MeetingDockButton active={camOn} danger={!camOn} pressed={camOn} onClick={() => setCamOn(value => !value)} ariaLabel={t(camOn ? "Turn camera off" : "Turn camera on")} label={t(camOn ? "Camera" : "Camera off")}>{camOn ? <Video size={18} /> : <VideoOff size={18} />}</MeetingDockButton>
              <MeetingDockButton active={sharing} pressed={sharing} onClick={() => setSharing(value => !value)} ariaLabel={t(sharing ? "Stop screen sharing" : "Share screen")} label={t(sharing ? "Stop sharing" : "Share screen")}>{sharing ? <MonitorOff size={18} /> : <Monitor size={18} />}</MeetingDockButton>
            </div>
          </> : meeting ? <div className="qm-state-card" style={cardStyle}><h2>{t("You left the meeting")}</h2><p>{t("The meeting remains open for other participants.")}</p><PrimaryButton onClick={() => setMediaVisible(true)}>{t("Rejoin")}</PrimaryButton></div>
          : <div className="qm-state-card" style={cardStyle} role="status"><p>{t("Loading meeting status…")}</p></div>}
        </main>

        <aside className="qm-host-panel" aria-label={t("Quick meeting sharing and participants")}>
          <section className="qm-panel-card" style={cardStyle}>
            <div className="qm-panel-heading"><h2><Link2 size={17} /> {t("Guest link")}</h2><span>{t(!meetingEnded && (meeting?.shareLink?.available || shareUrl) ? "Active" : "Unavailable")}</span></div>
            {meetingEnded ? <p>{t("Guest links are no longer valid.")}</p> : <>
              <p>{t("Anyone with this link can join as a guest. Convay sign-in is not required.")}</p>
              {shareUrl ? <>
                <label className="qm-sr-only" htmlFor="qm-share-link">{t("Quick Meeting guest link")}</label>
                <input id="qm-share-link" className="qm-input qm-input--link" readOnly value={shareUrl} onFocus={event => event.currentTarget.select()} />
                <div className="qm-link-actions">
                  <SecondaryButton leadingIcon={Copy} onClick={() => void copyLink()}>{t(copyLabel)}</SecondaryButton>
                  <SecondaryButton leadingIcon={Link2} onClick={() => void shareLink()}>{t("Share")}</SecondaryButton>
                </div>
              </> : <p className="qm-muted">{t("The original link is never stored in readable form. Create a new link to share it again.")}</p>}
              <div className="qm-link-actions qm-link-actions--manage">
                <SecondaryButton leadingIcon={RotateCcw} disabled={busy || meeting?.status !== "active"} onClick={() => {
                  if (shareUrl || meeting?.shareLink?.available) setConfirmation({ title: "Replace guest link?", message: "The previous link will stop working and its guests will be disconnected.", label: "Replace link", action: () => void rotateLink() });
                  else void rotateLink();
                }}>{t(shareUrl || meeting?.shareLink?.available ? "Replace link" : "Create link")}</SecondaryButton>
                <SecondaryButton leadingIcon={ShieldOff} disabled={busy || meeting?.status !== "active" || (!shareUrl && !meeting?.shareLink?.available)} onClick={() => setConfirmation({ title: "Revoke guest link?", message: "The link will stop working and guests who joined through it will be disconnected.", label: "Revoke link", action: () => void revokeLink() })}>{t("Revoke")}</SecondaryButton>
              </div>
              {meeting?.shareLink && <p className="qm-expiry">{t("Link expires {date}", { date: new Date(meeting.shareLink.expiresAt).toLocaleString() })}</p>}
            </>}
          </section>

          <section className="qm-panel-card" style={cardStyle}>
            <div className="qm-panel-heading"><h2><Users size={17} /> {t("Participants")}</h2><span>{meeting?.onlineCount ?? participants.length}/{meeting?.capacity ?? 4}</span></div>
            {meeting?.participants.length ? <ul className="qm-participant-list">
              {meeting.participants.map(person => <li key={person.identity}>
                <span className={`qm-presence ${person.online ? "is-online" : ""}`} aria-label={t(person.online ? "Online" : "Offline")} />
                <span className="qm-participant-name">{person.name}{" · "}{t(person.participantKind === "host" ? "Host" : "Guest")}</span>
                {person.participantKind === "guest" && person.online && <button type="button" className="qm-remove" onClick={() => setConfirmation({ title: "Remove guest?", message: t("Remove {name} from this Quick Meeting?", { name: person.name }), label: "Remove guest", action: () => void removeGuest(person.identity, person.name) })} aria-label={t("Remove {name}", { name: person.name })}>{t("Remove")}</button>}
              </li>)}
            </ul> : <p className="qm-muted">{t("No participant attendance has been recorded yet.")}</p>}
            {participants.length > 0 && <p className="qm-muted">{t("LiveKit presence updates while this page is open.")}</p>}
            {!!meeting?.unconfirmedCount && <p className="qm-error" role="status">{t("{count} connection(s) awaiting confirmation or cleanup.", { count: String(meeting.unconfirmedCount) })}</p>}
          </section>

          <section className="qm-panel-card" style={cardStyle}>
            <div className="qm-panel-heading"><h2><Lock size={17} /> {t("Guest admission")}</h2><span>{t(meetingEnded ? "Closed" : meeting?.admissionLocked ? "Paused" : "Open")}</span></div>
            {meetingEnded ? <p>{t("Guest admission is closed because the meeting has ended.")}</p> : <>
              <p>{t("Pause new joins while allowing current guests to reconnect.")}</p>
              <SecondaryButton leadingIcon={meeting?.admissionLocked ? Unlock : Lock} disabled={busy || meeting?.status !== "active"} onClick={() => void setLocked(!meeting?.admissionLocked)}>{t(meeting?.admissionLocked ? "Allow new guests" : "Pause new guests")}</SecondaryButton>
            </>}
          </section>

          <section className="qm-end-panel">
            <PrimaryButton className="qm-end-button" leadingIcon={PhoneOff} disabled={busy || meeting?.status !== "active"} onClick={() => setConfirmation({ title: "End meeting for everyone?", message: "Guest links will stop working and all participants will be disconnected.", label: "End meeting", action: () => void endMeeting() })}>{t(busy ? "Saving…" : "End meeting for everyone")}</PrimaryButton>
          </section>
        </aside>
      </div>
      {(error || notice) && <div className={`qm-toast ${error ? "qm-toast--error" : ""}`} role={error ? "alert" : "status"}>
        <span>{t(error || notice)}</span>
        <button type="button" aria-label={t("Dismiss message")} onClick={() => { setError(""); setNotice(""); }}>×</button>
      </div>}
      {confirmation && <SConfirmModal title={t(confirmation.title)} message={t(confirmation.message)} confirmLabel={t(confirmation.label)} danger layer="top"
        onClose={() => setConfirmation(null)} onConfirm={() => { const action = confirmation.action; setConfirmation(null); action(); }} />}
    </div>
  </FullScreenWorkspaceShell>;
}

type GuestMeetingInfo = { title: string; expiresAt: string; capacity: number; onlineCount: number };

function quickGuestStorage() {
  try { return window.sessionStorage; }
  catch { return null; }
}

function useGuestSession(routeToken: string | undefined) {
  const shareToken = resolveQuickGuestShareToken(routeToken, quickGuestStorage());
  useEffect(() => { rememberQuickGuestShareToken(routeToken, quickGuestStorage()); }, [routeToken]);
  const clientSessionId = useMemo(
    () => resolveQuickGuestSessionId(shareToken, quickGuestStorage(), () => crypto.randomUUID()),
    [shareToken],
  );
  return { shareToken, clientSessionId };
}

function GuestPrejoin({
  onJoin, busy, error, meetingTitle,
}: { onJoin: (name: string, mic: boolean, camera: boolean, micDevice: string, cameraDevice: string) => void; busy: boolean; error: string; meetingTitle: string }) {
  const t = useQuickMeetingCopy(true);
  const [name, setName] = useState("");
  const [micOn, setMicOn] = useState(false);
  const [cameraOn, setCameraOn] = useState(false);
  const [micDevice, setMicDevice] = useState("");
  const [cameraDevice, setCameraDevice] = useState("");
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [permissionError, setPermissionError] = useState("");
  const [stream, setStream] = useState<MediaStream | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const preview = useRef<HTMLVideoElement>(null);
  const [joined, setJoined] = useState(false);

  useEffect(() => {
    if (joined) return;
    let cancelled = false;
    let next: MediaStream | null = null;
    setPermissionError("");
    if (!micOn && !cameraOn) {
      setStream(null); streamRef.current = null;
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      setPermissionError("This browser does not support camera and microphone access. You can still join with both turned off.");
      return;
    }
    const constraints: MediaStreamConstraints = {
      audio: micOn ? { deviceId: micDevice ? { exact: micDevice } : undefined } : false,
      video: cameraOn ? { deviceId: cameraDevice ? { exact: cameraDevice } : undefined } : false,
    };
    void navigator.mediaDevices.getUserMedia(constraints).then(async captured => {
      next = captured;
      if (cancelled) { captured.getTracks().forEach(track => track.stop()); return; }
      streamRef.current = captured;
      setStream(captured);
      try {
        const list = await navigator.mediaDevices.enumerateDevices();
        if (!cancelled) setDevices(list.filter(device => device.kind === "audioinput" || device.kind === "videoinput"));
      } catch { /* Preview remains available without device labels. */ }
    }).catch(cause => {
      if (!cancelled) setPermissionError(displayError(cause, "Camera or microphone permission was denied. Turn off a device or retry."));
    });
    return () => {
      cancelled = true;
      next?.getTracks().forEach(track => track.stop());
      if (streamRef.current === next) streamRef.current = null;
    };
  }, [micOn, cameraOn, micDevice, cameraDevice, joined]);

  useEffect(() => { if (preview.current) preview.current.srcObject = stream; }, [stream]);

  function join() {
    const clean = name.trim().replace(/\s+/g, " ");
    if (clean.length < 2 || clean.length > 80) { setPermissionError("Enter a display name between 2 and 80 characters."); return; }
    streamRef.current?.getTracks().forEach(track => track.stop());
    streamRef.current = null;
    setStream(null);
    setJoined(true);
    onJoin(clean, micOn, cameraOn, micDevice, cameraDevice);
  }

  return <div className="qm-guest-card" style={cardStyle}>
    <div className="qm-guest-card__heading"><span className="qm-workspace__mark"><Video size={18} /></span><div><h1>{t("Join Quick Meeting")}</h1><p>{meetingTitle} · {t("Guest access")}</p></div></div>
    <div className="qm-guest-preview">
      {stream?.getVideoTracks().length ? <video ref={preview} autoPlay muted playsInline aria-label={t("Camera preview")} /> : <div className="qm-guest-preview__empty">{t(cameraOn ? "Camera preview will appear here" : "Camera off")}</div>}
    </div>
    <label htmlFor="qm-guest-name">{t("Your name")}</label>
    <input id="qm-guest-name" className="qm-input" value={name} maxLength={80} autoComplete="name" onChange={event => setName(event.target.value)} onKeyDown={event => { if (event.key === "Enter") join(); }} />
    <div className="qm-prejoin-devices">
      <label htmlFor="qm-guest-mic">{t("Microphone")}</label>
      <select id="qm-guest-mic" className="qm-input" value={micDevice} onChange={event => setMicDevice(event.target.value)} disabled={!micOn}>
        <option value="">{t("Default microphone")}</option>{devices.filter(device => device.kind === "audioinput").map(device => <option key={device.deviceId} value={device.deviceId}>{device.label || "Microphone"}</option>)}
      </select>
      <label htmlFor="qm-guest-camera">{t("Camera")}</label>
      <select id="qm-guest-camera" className="qm-input" value={cameraDevice} onChange={event => setCameraDevice(event.target.value)} disabled={!cameraOn}>
        <option value="">{t("Default camera")}</option>{devices.filter(device => device.kind === "videoinput").map(device => <option key={device.deviceId} value={device.deviceId}>{device.label || "Camera"}</option>)}
      </select>
    </div>
    <div className="qm-prejoin-toggles">
      <button type="button" className={`qm-control ${micOn ? "" : "is-off"}`} onClick={() => setMicOn(value => !value)} aria-pressed={micOn}>{micOn ? <Mic size={18} /> : <MicOff size={18} />}{t(micOn ? "Microphone on" : "Microphone off")}</button>
      <button type="button" className={`qm-control ${cameraOn ? "" : "is-off"}`} onClick={() => setCameraOn(value => !value)} aria-pressed={cameraOn}>{cameraOn ? <Video size={18} /> : <VideoOff size={18} />}{t(cameraOn ? "Camera on" : "Camera off")}</button>
    </div>
    {(error || permissionError) && <p className="qm-error" role="alert">{t(error || permissionError)}</p>}
    <PrimaryButton fullWidth loading={busy} loadingText={t("Joining…")} onClick={join}>{t("Join meeting")}</PrimaryButton>
  </div>;
}

export function QuickMeetingGuestPage() {
  const { shareToken: routeToken } = useParams<{ shareToken?: string }>();
  const { shareToken, clientSessionId } = useGuestSession(routeToken);
  // Reset prejoin/media/async link state when the capability changes in this tab.
  return <QuickMeetingGuestFlow
    key={shareToken}
    shareToken={shareToken}
    clientSessionId={clientSessionId}
    routeToken={routeToken}
  />;
}

function QuickMeetingGuestFlow({
  shareToken, clientSessionId, routeToken,
}: { shareToken: string; clientSessionId: string; routeToken: string | undefined }) {
  const t = useQuickMeetingCopy(true);
  const [meeting, setMeeting] = useState<GuestMeetingInfo | null>(null);
  const [phase, setPhase] = useState<"checking" | "prejoin" | "live" | "left" | "unavailable">("checking");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [displayName, setDisplayName] = useState("");
  const [micOn, setMicOn] = useState(false);
  const [camOn, setCamOn] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [viewMode, setViewMode] = useState<"speaker" | "gallery">("gallery");
  const [micDevice, setMicDevice] = useState("");
  const [cameraDevice, setCameraDevice] = useState("");
  const [participants, setParticipants] = useState<Array<{ identity: string; name: string; isLocal: boolean }>>([]);

  const checkLink = useCallback(async () => {
    if (!shareToken) {
      setPhase("unavailable"); setError("This quick meeting link is unavailable. Ask the host for a new link."); return;
    }
    setError(""); setPhase("checking");
    try {
      const data = await quickMeetingApi.inspectGuest(shareToken, clientSessionId);
      setMeeting(data);
      setPhase("prejoin");
    } catch (cause) {
      setPhase("unavailable"); setError(displayError(cause, "This quick meeting link is unavailable."));
    }
  }, [shareToken, clientSessionId]);

  useEffect(() => {
    document.documentElement.setAttribute("data-quick-guest", "true");
    if (routeToken) {
      const base = import.meta.env.BASE_URL.endsWith("/") ? import.meta.env.BASE_URL : `${import.meta.env.BASE_URL}/`;
      window.history.replaceState(window.history.state, "", `${base}quick-meeting`);
    }
    void checkLink();
    return () => { document.documentElement.removeAttribute("data-quick-guest"); };
  }, [checkLink, routeToken]);

  const requestAdmission = useCallback((id: string) => {
    void id;
    return quickMeetingApi.guestJoin(shareToken, clientSessionId, displayName);
  }, [shareToken, clientSessionId, displayName]);
  const confirmPresence = useCallback(async () => {
    const result = await quickMeetingApi.confirmGuestJoin(shareToken, clientSessionId, displayName);
    if (result.confirmed !== true) throw new Error("Meeting attendance could not be confirmed.");
  }, [shareToken, clientSessionId, displayName]);
  const onPresence = useCallback((connected: boolean, identity?: string) => {
    if (connected || !identity) return;
    void quickMeetingApi.guestLeave(shareToken, clientSessionId, displayName).catch(() => { /* The link may have been revoked. */ });
  }, [shareToken, clientSessionId, displayName]);
  const onParticipants = useCallback((next: Array<{ identity: string; name: string; isLocal: boolean }>) => setParticipants(next), []);

  function enter(name: string, microphone: boolean, camera: boolean, mic: string, webcam: string) {
    setDisplayName(name); setMicOn(microphone); setCamOn(camera); setMicDevice(mic); setCameraDevice(webcam); setPhase("live"); setError("");
  }

  function leave() {
    setPhase("left");
  }

  const retry = () => { void checkLink(); };

  return <main className="qm-guest-page">
    <div className="qm-guest-brand"><span className="qm-workspace__mark" aria-hidden="true"><Video size={18} /></span><span>Convay · {t("Quick Meeting")}</span></div>
    {phase === "checking" && <div className="qm-state-card" style={cardStyle} role="status"><p>{t("Checking guest link…")}</p></div>}
    {phase === "unavailable" && <div className="qm-state-card" style={cardStyle}>
      <h1>{t("Unable to join")}</h1><p role="alert">{t(error)}</p><SecondaryButton leadingIcon={RotateCcw} onClick={retry}>{t("Check link again")}</SecondaryButton>
    </div>}
    {phase === "prejoin" && <GuestPrejoin onJoin={enter} busy={busy} error={error} meetingTitle={meeting?.title ?? "Quick Meeting"} />}
    {phase === "left" && <div className="qm-state-card" style={cardStyle}>
      <h1>{t("You left the meeting")}</h1><p>{meeting?.title || t("Quick Meeting")} · {t("The meeting remains open for other participants.")}</p>{error && <p role="alert" className="qm-error">{t(error)}</p>}<PrimaryButton onClick={retry}>{t("Rejoin")}</PrimaryButton>
    </div>}
    {phase === "live" && <section className="qm-guest-live">
      <header className="qm-guest-live__header"><div><h1>{meeting?.title || t("Quick Meeting")}</h1><p>{t("Guest")} · {displayName}</p></div><SecondaryButton leadingIcon={DoorOpen} onClick={leave}>{t("Leave meeting")}</SecondaryButton></header>
      {error && <p role="alert" className="qm-error qm-guest-live__error">{t(error)}</p>}
      <div className="qm-viewbar" role="group" aria-label={t("Meeting view")}>
        <MeetingViewModeButton label={t("Speaker")} active={viewMode === "speaker"} onClick={() => setViewMode("speaker")} />
        <MeetingViewModeButton label={t("Gallery")} active={viewMode === "gallery"} onClick={() => setViewMode("gallery")} />
      </div>
      <LiveMeetingMedia
        meetingId="quick-guest" layout={viewMode}
        micOn={micOn} camOn={camOn} sharing={sharing}
        onMicChange={setMicOn} onCamChange={setCamOn} onSharingChange={setSharing}
        requestAdmission={requestAdmission} onPresence={onPresence} confirmPresence={confirmPresence} onParticipants={onParticipants}
        initialMicDeviceId={micDevice} initialCameraDeviceId={cameraDevice} translate={t}
      />
      <div className="qm-media-controls qm-meeting-dock" role="toolbar" aria-label={t("Guest meeting media controls")}>
        <MeetingDockButton active={micOn} danger={!micOn} pressed={micOn} onClick={() => setMicOn(value => !value)} label={t(micOn ? "Mute" : "Unmute")}>{micOn ? <Mic size={18} /> : <MicOff size={18} />}</MeetingDockButton>
        <MeetingDockButton active={camOn} danger={!camOn} pressed={camOn} onClick={() => setCamOn(value => !value)} label={t(camOn ? "Camera" : "Camera off")}>{camOn ? <Video size={18} /> : <VideoOff size={18} />}</MeetingDockButton>
        <MeetingDockButton active={sharing} pressed={sharing} onClick={() => setSharing(value => !value)} label={t(sharing ? "Stop sharing" : "Share screen")}>{sharing ? <MonitorOff size={18} /> : <Monitor size={18} />}</MeetingDockButton>
        <span className="qm-online-count"><Users size={16} /> {participants.length} {t("Online")}</span>
      </div>
    </section>}
  </main>;
}
