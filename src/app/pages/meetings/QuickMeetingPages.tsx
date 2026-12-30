import React from "react";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent } from "react";
import { useLocation, useNavigate, useParams } from "react-router";
import {
  Copy, DoorOpen, Link2, Lock, Mic, MicOff, Monitor, MonitorOff,
  MoreHorizontal, PhoneOff, RotateCcw, ShieldOff, Unlock, Users, Video, VideoOff,
} from "lucide-react";
import { FullScreenWorkspaceShell } from "../../components/shared/FullScreenWorkspaceShell";
import { PrimaryButton } from "../../components/buttons/PrimaryButton";
import { SecondaryButton } from "../../components/buttons/SecondaryButton";
import { SConfirmModal } from "../../components/modals/SConfirmModal";
import { LiveMeetingMedia } from "./LiveMeetingMedia";
import { MeetingDockButton } from "./MeetingDockButton";
import { UniversalLiveMeetingShell, type UniversalLiveTab } from "./UniversalLiveMeetingShell";
import { quickGuestShareUrl, quickMeetingApi, type QuickMeetingState } from "../../services/quickMeetingApi";
import { rememberQuickGuestShareToken, resolveQuickGuestSessionId, resolveQuickGuestShareToken } from "./quickGuestSession";
import { useQuickMeetingCopy } from "./quickMeetingCopy";

const cardStyle: CSSProperties = {
  background: "var(--color-surface)",
  border: "1px solid var(--color-border)",
  borderRadius: "var(--radius-lg)",
  boxShadow: "var(--shadow-sm)",
};

const darkStageCardStyle: CSSProperties = {
  maxWidth: 440,
  width: "100%",
  margin: "auto",
  padding: "1.5rem",
  borderRadius: 16,
  background: "#0f172a",
  border: "1px solid #26364d",
  color: "#f1f5f9",
  display: "flex",
  flexDirection: "column",
  alignItems: "center",
  textAlign: "center",
  gap: "0.65rem",
  boxShadow: "0 16px 36px rgba(2, 6, 23, 0.55)",
};

const darkPanelBtnStyle: CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  gap: "0.38rem",
  minHeight: 36,
  padding: "0.42rem 0.78rem",
  borderRadius: 8,
  border: "1px solid #334155",
  background: "#162236",
  color: "#e2e8f0",
  fontSize: "0.76rem",
  fontWeight: 600,
  cursor: "pointer",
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
  const [mediaVisible, setMediaVisible] = useState(true);
  const [viewMode, setViewMode] = useState<"speaker" | "gallery">("speaker");
  const [panelOpen, setPanelOpen] = useState(() =>
    typeof window !== "undefined" ? window.innerWidth >= 768 : true
  );
  const [panelTab, setPanelTab] = useState<"share" | "participants">("share");
  const [mobileOverflowOpen, setMobileOverflowOpen] = useState(false);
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
    void name;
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
  const onlineCount = meeting?.onlineCount ?? participants.length;
  const capacity = meeting?.capacity ?? 4;
  const canControlMedia = Boolean(meeting && mediaVisible && !meetingEnded);

  const hostTabs: UniversalLiveTab[] = [
    { id: "share", label: t("Guest link"), icon: <Link2 size={15} /> },
    { id: "participants", label: t("Participants"), icon: <Users size={15} />, badge: onlineCount },
  ];

  const promptEndMeeting = () => {
    setMobileOverflowOpen(false);
    setConfirmation({
      title: "End meeting for everyone?",
      message: "Guest links will stop working and all participants will be disconnected.",
      label: "End meeting",
      action: () => void endMeeting(),
    });
  };

  const openPanelOnTab = (tab: "share" | "participants") => {
    if (panelOpen && panelTab === tab) {
      setPanelOpen(false);
    } else {
      setPanelTab(tab);
      setPanelOpen(true);
    }
  };

  return <FullScreenWorkspaceShell open title={t("Quick Meeting")} onClose={onClose} confirmOnClose={t("Leave this Quick Meeting? It will remain open for other participants.")}>
    <UniversalLiveMeetingShell
      mode="quick-host"
      title={meeting?.title || t("Quick Meeting")}
      subtitle={t(meetingEnded ? "Meeting ended" : meeting ? "Quick Meeting · Guest link" : "Verifying meeting…")}
      statusLabel={t(meetingEnded ? "Ended" : meeting ? "Live" : "Connecting")}
      statusColor={meetingEnded ? "#94a3b8" : "#22c55e"}
      onBack={onClose}
      backAriaLabel={t("Close quick meeting")}
      topBarActions={
        <>
          {!meetingEnded && mediaVisible && (
            <button
              type="button"
              onClick={() => setMediaVisible(false)}
              style={{
                display: "inline-flex", alignItems: "center", gap: "0.35rem",
                padding: "0.32rem 0.68rem", borderRadius: 8,
                border: "1px solid #334155", background: "#162236", color: "#e2e8f0",
                fontSize: "0.74rem", fontWeight: 600, cursor: "pointer", whiteSpace: "nowrap",
              }}
            >
              <DoorOpen size={14} />
              <span>{t("Leave")}</span>
            </button>
          )}
          {!meetingEnded && (
            <button
              type="button"
              disabled={busy || meeting?.status !== "active"}
              onClick={promptEndMeeting}
              style={{
                display: "inline-flex", alignItems: "center", gap: "0.35rem",
                padding: "0.32rem 0.72rem", borderRadius: 8,
                border: "1px solid rgba(239,68,68,0.5)", background: "rgba(220,38,38,0.9)", color: "#fff",
                fontSize: "0.74rem", fontWeight: 700, cursor: busy || meeting?.status !== "active" ? "not-allowed" : "pointer",
                opacity: busy || meeting?.status !== "active" ? 0.55 : 1, whiteSpace: "nowrap",
              }}
            >
              <PhoneOff size={14} />
              <span>{t("End meeting")}</span>
            </button>
          )}
        </>
      }
      viewOptions={canControlMedia ? [
        { id: "speaker", label: t("Speaker") },
        { id: "gallery", label: t("Gallery") },
      ] : undefined}
      activeView={viewMode}
      onViewChange={id => setViewMode(id as "speaker" | "gallery")}
      viewBarIndicator={
        meeting?.admissionLocked && !meetingEnded ? (
          <span style={{
            display: "inline-flex", alignItems: "center", gap: "0.3rem",
            fontSize: "0.68rem", fontWeight: 700, padding: "0.18rem 0.55rem", borderRadius: 9999,
            background: "rgba(245,158,11,0.16)", border: "1px solid rgba(245,158,11,0.4)", color: "#fcd34d",
          }}>
            <Lock size={12} /> {t("Admission paused")}
          </span>
        ) : undefined
      }
      stageContent={
        meetingEnded ? (
          <div style={darkStageCardStyle}>
            <div style={{ width: 46, height: 46, borderRadius: 12, background: "rgba(148,163,184,0.14)", display: "inline-flex", alignItems: "center", justifyContent: "center", color: "#cbd5e1" }}>
              <PhoneOff size={22} />
            </div>
            <h2 style={{ margin: 0, fontSize: "1.08rem", fontWeight: 700 }}>{t("This Quick Meeting has ended")}</h2>
            <p style={{ margin: 0, fontSize: "0.82rem", color: "#94a3b8" }}>{t("Guest links are no longer valid.")}</p>
            <PrimaryButton onClick={() => navigate("/meetings/quick-meeting")}>{t("Start another meeting")}</PrimaryButton>
          </div>
        ) : meeting && mediaVisible ? (
          <LiveMeetingMedia
            meetingId={quickMeetingId}
            layout={viewMode}
            micOn={micOn}
            camOn={camOn}
            sharing={sharing}
            onMicChange={setMicOn}
            onCamChange={setCamOn}
            onSharingChange={setSharing}
            requestAdmission={requestAdmission}
            onPresence={onPresence}
            confirmPresence={confirmPresence}
            onParticipants={onParticipants}
            translate={t}
          />
        ) : meeting ? (
          <div style={darkStageCardStyle}>
            <div style={{ width: 46, height: 46, borderRadius: 12, background: "rgba(59,130,246,0.16)", display: "inline-flex", alignItems: "center", justifyContent: "center", color: "#93c5fd" }}>
              <DoorOpen size={22} />
            </div>
            <h2 style={{ margin: 0, fontSize: "1.08rem", fontWeight: 700 }}>{t("You left the meeting")}</h2>
            <p style={{ margin: 0, fontSize: "0.82rem", color: "#94a3b8" }}>{t("The meeting remains open for other participants.")}</p>
            <PrimaryButton onClick={() => setMediaVisible(true)}>{t("Rejoin")}</PrimaryButton>
          </div>
        ) : (
          <div style={darkStageCardStyle} role="status">
            <p style={{ margin: 0, fontSize: "0.86rem", color: "#cbd5e1" }}>{t("Loading meeting status…")}</p>
          </div>
        )
      }
      dockContent={
        <>
          <MeetingDockButton
            active={micOn}
            danger={!micOn}
            pressed={micOn}
            disabled={!canControlMedia}
            onClick={() => setMicOn(value => !value)}
            ariaLabel={t(micOn ? "Mute microphone" : "Unmute microphone")}
            label={t(micOn ? "Mute" : "Unmute")}
          >
            {micOn ? <Mic size={18} /> : <MicOff size={18} />}
          </MeetingDockButton>
          <MeetingDockButton
            active={camOn}
            danger={!camOn}
            pressed={camOn}
            disabled={!canControlMedia}
            onClick={() => setCamOn(value => !value)}
            ariaLabel={t(camOn ? "Turn camera off" : "Turn camera on")}
            label={t(camOn ? "Camera" : "Camera off")}
          >
            {camOn ? <Video size={18} /> : <VideoOff size={18} />}
          </MeetingDockButton>
          <MeetingDockButton
            active={sharing}
            pressed={sharing}
            disabled={!canControlMedia}
            onClick={() => setSharing(value => !value)}
            ariaLabel={t(sharing ? "Stop screen sharing" : "Share screen")}
            label={t(sharing ? "Stop sharing" : "Share screen")}
          >
            {sharing ? <MonitorOff size={18} /> : <Monitor size={18} />}
          </MeetingDockButton>
          <MeetingDockButton
            active={panelOpen && panelTab === "share"}
            pressed={panelOpen && panelTab === "share"}
            onClick={() => openPanelOnTab("share")}
            ariaLabel={t("Guest link")}
            label={t("Guest link")}
          >
            <Link2 size={18} />
          </MeetingDockButton>
          <MeetingDockButton
            active={panelOpen && panelTab === "participants"}
            pressed={panelOpen && panelTab === "participants"}
            onClick={() => openPanelOnTab("participants")}
            ariaLabel={t("Participants")}
            label={`${t("Participants")} (${onlineCount})`}
          >
            <Users size={18} />
          </MeetingDockButton>
        </>
      }
      dockLeaveButton={
        !meetingEnded && mediaVisible ? (
          <button
            type="button"
            className="convay-live-leave"
            onClick={() => setMediaVisible(false)}
            style={{
              display: "inline-flex", alignItems: "center", gap: "0.4rem",
              padding: "0.52rem 1rem", borderRadius: 10, border: "none",
              background: "#ef4444", color: "#fff", fontSize: "0.78rem", fontWeight: 700, cursor: "pointer",
            }}
          >
            <PhoneOff size={15} />
            <span>{t("Leave")}</span>
          </button>
        ) : undefined
      }
      mobileDockContent={
        <>
          <button
            type="button"
            disabled={!canControlMedia}
            className={`convay-mobile-dock-btn${!micOn ? " is-danger" : " is-active"}`}
            onClick={() => setMicOn(value => !value)}
            aria-label={t(micOn ? "Mute microphone" : "Unmute microphone")}
          >
            <span className="convay-mobile-dock-btn__circle">{micOn ? <Mic size={19} /> : <MicOff size={19} />}</span>
            <span>{t(micOn ? "Mute" : "Unmute")}</span>
          </button>
          <button
            type="button"
            disabled={!canControlMedia}
            className={`convay-mobile-dock-btn${!camOn ? " is-danger" : " is-active"}`}
            onClick={() => setCamOn(value => !value)}
            aria-label={t(camOn ? "Turn camera off" : "Turn camera on")}
          >
            <span className="convay-mobile-dock-btn__circle">{camOn ? <Video size={19} /> : <VideoOff size={19} />}</span>
            <span>{t(camOn ? "Video" : "Cam Off")}</span>
          </button>
          <button
            type="button"
            className={`convay-mobile-dock-btn${panelOpen && panelTab === "share" ? " is-active" : ""}`}
            onClick={() => openPanelOnTab("share")}
            aria-label={t("Guest link")}
          >
            <span className="convay-mobile-dock-btn__circle"><Link2 size={19} /></span>
            <span>{t("Link")}</span>
          </button>
          <button
            type="button"
            className={`convay-mobile-dock-btn${panelOpen && panelTab === "participants" ? " is-active" : ""}`}
            onClick={() => openPanelOnTab("participants")}
            aria-label={t("Participants")}
          >
            <span className="convay-mobile-dock-btn__circle">
              <Users size={19} />
              {onlineCount > 0 && <span className="convay-mobile-dock-btn__badge">{onlineCount}</span>}
            </span>
            <span>{t("People")}</span>
          </button>
          <button
            type="button"
            className="convay-mobile-dock-btn"
            onClick={() => setMobileOverflowOpen(true)}
            aria-label={t("More host controls")}
          >
            <span className="convay-mobile-dock-btn__circle"><MoreHorizontal size={19} /></span>
            <span>{t("More")}</span>
          </button>
          {!meetingEnded && mediaVisible && (
            <button
              type="button"
              className="convay-mobile-dock-btn is-leave"
              onClick={() => setMediaVisible(false)}
              aria-label={t("Leave")}
            >
              <span className="convay-mobile-dock-btn__circle"><PhoneOff size={19} /></span>
              <span>{t("Leave")}</span>
            </button>
          )}
        </>
      }
      mobileOverflowTitle={t("Host Controls")}
      mobileOverflowOpen={mobileOverflowOpen}
      onMobileOverflowOpenChange={setMobileOverflowOpen}
      mobileOverflowContent={
        <div className="convay-mobile-action-grid">
          <button
            type="button"
            disabled={!canControlMedia}
            className={`convay-mobile-action-tile${sharing ? " is-active" : ""}`}
            onClick={() => { setSharing(v => !v); setMobileOverflowOpen(false); }}
          >
            {sharing ? <MonitorOff size={19} /> : <Monitor size={19} />}
            <span>{t(sharing ? "Stop sharing" : "Share screen")}</span>
          </button>
          <button
            type="button"
            disabled={!shareUrl || meetingEnded}
            className="convay-mobile-action-tile"
            onClick={() => { void copyLink(); setMobileOverflowOpen(false); }}
          >
            <Copy size={19} />
            <span>{t(copyLabel)}</span>
          </button>
          <button
            type="button"
            disabled={busy || meeting?.status !== "active"}
            className={`convay-mobile-action-tile${meeting?.admissionLocked ? " is-active" : ""}`}
            onClick={() => { void setLocked(!meeting?.admissionLocked); setMobileOverflowOpen(false); }}
          >
            {meeting?.admissionLocked ? <Unlock size={19} /> : <Lock size={19} />}
            <span>{t(meeting?.admissionLocked ? "Allow new guests" : "Pause new guests")}</span>
          </button>
          <button
            type="button"
            disabled={busy || meeting?.status !== "active"}
            className="convay-mobile-action-tile is-danger"
            onClick={promptEndMeeting}
          >
            <PhoneOff size={19} />
            <span>{t("End meeting")}</span>
          </button>
        </div>
      }
      panelTitle={t("Host Controls")}
      panelAriaLabel={t("Quick meeting sharing and participants")}
      panelOpen={panelOpen}
      onPanelOpenChange={setPanelOpen}
      panelTabs={hostTabs}
      activeTab={panelTab}
      onTabChange={id => setPanelTab(id as "share" | "participants")}
      panelContent={
        panelTab === "share" ? (
          <div style={{ display: "flex", flexDirection: "column", gap: "0.75rem" }}>
            <section className="clw-card" style={{ padding: "0.85rem", display: "flex", flexDirection: "column", gap: "0.55rem" }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "0.5rem" }}>
                <h2 style={{ margin: 0, display: "inline-flex", alignItems: "center", gap: "0.4rem", fontSize: "0.84rem", fontWeight: 700, color: "#f8fafc" }}>
                  <Link2 size={15} /> {t("Guest link")}
                </h2>
                <span style={{
                  fontSize: "0.66rem", fontWeight: 700, padding: "0.14rem 0.5rem", borderRadius: 9999,
                  background: !meetingEnded && (meeting?.shareLink?.available || shareUrl) ? "rgba(34,197,94,0.16)" : "rgba(148,163,184,0.16)",
                  color: !meetingEnded && (meeting?.shareLink?.available || shareUrl) ? "#86efac" : "#94a3b8",
                }}>
                  {t(!meetingEnded && (meeting?.shareLink?.available || shareUrl) ? "Active" : "Unavailable")}
                </span>
              </div>
              {meetingEnded ? (
                <p style={{ margin: 0, fontSize: "0.78rem", color: "#94a3b8" }}>{t("Guest links are no longer valid.")}</p>
              ) : (
                <>
                  <p style={{ margin: 0, fontSize: "0.76rem", color: "#94a3b8", lineHeight: 1.45 }}>
                    {t("Anyone with this link can join as a guest. Convay sign-in is not required.")}
                  </p>
                  {shareUrl ? (
                    <>
                      <label className="qm-sr-only" htmlFor="qm-share-link">{t("Quick Meeting guest link")}</label>
                      <input
                        id="qm-share-link"
                        className="clw-input"
                        readOnly
                        value={shareUrl}
                        onFocus={event => event.currentTarget.select()}
                      />
                      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0.45rem" }}>
                        <button type="button" style={darkPanelBtnStyle} onClick={() => void copyLink()}>
                          <Copy size={14} /> {t(copyLabel)}
                        </button>
                        <button type="button" style={darkPanelBtnStyle} onClick={() => void shareLink()}>
                          <Link2 size={14} /> {t("Share")}
                        </button>
                      </div>
                    </>
                  ) : (
                    <p style={{ margin: 0, fontSize: "0.74rem", color: "#94a3b8", fontStyle: "italic" }}>
                      {t("The original link is never stored in readable form. Create a new link to share it again.")}
                    </p>
                  )}
                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0.45rem" }}>
                    <button
                      type="button"
                      style={{ ...darkPanelBtnStyle, opacity: busy || meeting?.status !== "active" ? 0.5 : 1 }}
                      disabled={busy || meeting?.status !== "active"}
                      onClick={() => {
                        if (shareUrl || meeting?.shareLink?.available) {
                          setConfirmation({
                            title: "Replace guest link?",
                            message: "The previous link will stop working and its guests will be disconnected.",
                            label: "Replace link",
                            action: () => void rotateLink(),
                          });
                        } else {
                          void rotateLink();
                        }
                      }}
                    >
                      <RotateCcw size={14} /> {t(shareUrl || meeting?.shareLink?.available ? "Replace link" : "Create link")}
                    </button>
                    <button
                      type="button"
                      style={{
                        ...darkPanelBtnStyle,
                        borderColor: "rgba(239,68,68,0.4)",
                        color: "#fca5a5",
                        opacity: busy || meeting?.status !== "active" || (!shareUrl && !meeting?.shareLink?.available) ? 0.45 : 1,
                      }}
                      disabled={busy || meeting?.status !== "active" || (!shareUrl && !meeting?.shareLink?.available)}
                      onClick={() => setConfirmation({
                        title: "Revoke guest link?",
                        message: "The link will stop working and guests who joined through it will be disconnected.",
                        label: "Revoke link",
                        action: () => void revokeLink(),
                      })}
                    >
                      <ShieldOff size={14} /> {t("Revoke")}
                    </button>
                  </div>
                  {meeting?.shareLink && (
                    <p style={{ margin: 0, fontSize: "0.69rem", color: "#94a3b8" }}>
                      {t("Link expires {date}", { date: new Date(meeting.shareLink.expiresAt).toLocaleString() })}
                    </p>
                  )}
                </>
              )}
            </section>

            <section className="clw-card" style={{ padding: "0.85rem", display: "flex", flexDirection: "column", gap: "0.55rem" }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "0.5rem" }}>
                <h2 style={{ margin: 0, display: "inline-flex", alignItems: "center", gap: "0.4rem", fontSize: "0.84rem", fontWeight: 700, color: "#f8fafc" }}>
                  <Lock size={15} /> {t("Guest admission")}
                </h2>
                <span style={{
                  fontSize: "0.66rem", fontWeight: 700, padding: "0.14rem 0.5rem", borderRadius: 9999,
                  background: meetingEnded ? "rgba(148,163,184,0.16)" : meeting?.admissionLocked ? "rgba(245,158,11,0.16)" : "rgba(34,197,94,0.16)",
                  color: meetingEnded ? "#94a3b8" : meeting?.admissionLocked ? "#fcd34d" : "#86efac",
                }}>
                  {t(meetingEnded ? "Closed" : meeting?.admissionLocked ? "Paused" : "Open")}
                </span>
              </div>
              {meetingEnded ? (
                <p style={{ margin: 0, fontSize: "0.76rem", color: "#94a3b8" }}>
                  {t("Guest admission is closed because the meeting has ended.")}
                </p>
              ) : (
                <>
                  <p style={{ margin: 0, fontSize: "0.76rem", color: "#94a3b8", lineHeight: 1.45 }}>
                    {t("Pause new joins while allowing current guests to reconnect.")}
                  </p>
                  <button
                    type="button"
                    style={{ ...darkPanelBtnStyle, width: "100%", opacity: busy || meeting?.status !== "active" ? 0.5 : 1 }}
                    disabled={busy || meeting?.status !== "active"}
                    onClick={() => void setLocked(!meeting?.admissionLocked)}
                  >
                    {meeting?.admissionLocked ? <Unlock size={14} /> : <Lock size={14} />}
                    <span>{t(meeting?.admissionLocked ? "Allow new guests" : "Pause new guests")}</span>
                  </button>
                </>
              )}
            </section>

            <section style={{ marginTop: "auto", paddingTop: "0.25rem" }}>
              <button
                type="button"
                disabled={busy || meeting?.status !== "active"}
                onClick={promptEndMeeting}
                style={{
                  width: "100%", display: "inline-flex", alignItems: "center", justifyContent: "center", gap: "0.45rem",
                  minHeight: 42, padding: "0.55rem 0.9rem", borderRadius: 10,
                  border: "1px solid rgba(239,68,68,0.5)", background: "rgba(220,38,38,0.92)", color: "#fff",
                  fontSize: "0.8rem", fontWeight: 700,
                  cursor: busy || meeting?.status !== "active" ? "not-allowed" : "pointer",
                  opacity: busy || meeting?.status !== "active" ? 0.5 : 1,
                }}
              >
                <PhoneOff size={15} />
                <span>{t(busy ? "Saving…" : "End meeting for everyone")}</span>
              </button>
            </section>
          </div>
        ) : (
          <section className="clw-card" style={{ padding: "0.85rem", display: "flex", flexDirection: "column", gap: "0.65rem" }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "0.5rem" }}>
              <h2 style={{ margin: 0, display: "inline-flex", alignItems: "center", gap: "0.4rem", fontSize: "0.84rem", fontWeight: 700, color: "#f8fafc" }}>
                <Users size={15} /> {t("Participants")}
              </h2>
              <span style={{
                fontSize: "0.68rem", fontWeight: 700, padding: "0.14rem 0.55rem", borderRadius: 9999,
                background: "#0b1322", border: "1px solid #26364d", color: "#cbd5e1", fontVariantNumeric: "tabular-nums",
              }}>
                {onlineCount}/{capacity}
              </span>
            </div>
            {meeting?.participants.length ? (
              <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: "0.45rem" }}>
                {meeting.participants.map(person => (
                  <li
                    key={person.identity}
                    style={{
                      display: "flex", alignItems: "center", gap: "0.55rem",
                      padding: "0.52rem 0.65rem", borderRadius: 9,
                      background: "#0b1322", border: "1px solid #1e2d44",
                    }}
                  >
                    <span
                      aria-label={t(person.online ? "Online" : "Offline")}
                      style={{
                        width: 8, height: 8, borderRadius: "50%", flexShrink: 0,
                        background: person.online ? "#22c55e" : "#64748b",
                      }}
                    />
                    <span style={{ flex: 1, minWidth: 0, fontSize: "0.78rem", fontWeight: 600, color: "#f1f5f9", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {person.name}{" · "}
                      <span style={{ color: "#94a3b8", fontWeight: 500 }}>
                        {t(person.participantKind === "host" ? "Host" : "Guest")}
                      </span>
                    </span>
                    {person.participantKind === "guest" && person.online && (
                      <button
                        type="button"
                        onClick={() => setConfirmation({
                          title: "Remove guest?",
                          message: t("Remove {name} from this Quick Meeting?", { name: person.name }),
                          label: "Remove guest",
                          action: () => void removeGuest(person.identity, person.name),
                        })}
                        aria-label={t("Remove {name}", { name: person.name })}
                        style={{
                          padding: "0.24rem 0.55rem", borderRadius: 7,
                          border: "1px solid rgba(239,68,68,0.45)", background: "rgba(239,68,68,0.14)",
                          color: "#fca5a5", fontSize: "0.7rem", fontWeight: 700, cursor: "pointer",
                        }}
                      >
                        {t("Remove")}
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            ) : (
              <p style={{ margin: 0, fontSize: "0.76rem", color: "#94a3b8" }}>
                {t("No participant attendance has been recorded yet.")}
              </p>
            )}
            {participants.length > 0 && (
              <p style={{ margin: 0, fontSize: "0.72rem", color: "#94a3b8" }}>
                {t("LiveKit presence updates while this page is open.")}
              </p>
            )}
            {!!meeting?.unconfirmedCount && (
              <p role="status" style={{ margin: 0, fontSize: "0.74rem", color: "#fca5a5", fontWeight: 600 }}>
                {t("{count} connection(s) awaiting confirmation or cleanup.", { count: String(meeting.unconfirmedCount) })}
              </p>
            )}
          </section>
        )
      }
      overlays={
        <>
          {(error || notice) && (
            <div
              role={error ? "alert" : "status"}
              style={{
                position: "fixed", left: "50%", bottom: 84, transform: "translateX(-50%)",
                zIndex: 60, maxWidth: "min(92vw, 520px)",
                display: "flex", alignItems: "center", gap: "0.65rem",
                padding: "0.6rem 0.9rem", borderRadius: 11,
                background: error ? "#7f1d1d" : "#0f172a",
                border: `1px solid ${error ? "#ef4444" : "#334155"}`,
                color: "#f8fafc", fontSize: "0.78rem", fontWeight: 600,
                boxShadow: "0 12px 28px rgba(2,6,23,0.6)",
              }}
            >
              <span>{t(error || notice)}</span>
              <button
                type="button"
                aria-label={t("Dismiss message")}
                onClick={() => { setError(""); setNotice(""); }}
                style={{
                  background: "transparent", border: "none", color: "#e2e8f0",
                  fontSize: "1rem", lineHeight: 1, cursor: "pointer", padding: "0 0.2rem",
                }}
              >
                ×
              </button>
            </div>
          )}
          {confirmation && (
            <SConfirmModal
              title={t(confirmation.title)}
              message={t(confirmation.message)}
              confirmLabel={t(confirmation.label)}
              danger
              layer="top"
              onClose={() => setConfirmation(null)}
              onConfirm={() => { const action = confirmation.action; setConfirmation(null); action(); }}
            />
          )}
        </>
      }
    />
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
  const [busy] = useState(false);
  const [displayName, setDisplayName] = useState("");
  const [micOn, setMicOn] = useState(false);
  const [camOn, setCamOn] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [viewMode, setViewMode] = useState<"speaker" | "gallery">("speaker");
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

  // Full-viewport Universal Live Meeting Panel for Guest (strictly zero governance controls)
  if (phase === "live") {
    return (
      <div style={{ height: "100dvh", width: "100%" }}>
        <UniversalLiveMeetingShell
          mode="quick-guest"
          title={meeting?.title || t("Quick Meeting")}
          subtitle={`${t("Guest")} · ${displayName}`}
          statusLabel={`${participants.length} ${t("Online")}`}
          statusColor="#22c55e"
          topBarActions={
            <button
              type="button"
              onClick={leave}
              style={{
                display: "inline-flex", alignItems: "center", gap: "0.35rem",
                padding: "0.32rem 0.72rem", borderRadius: 8,
                border: "1px solid rgba(239,68,68,0.5)", background: "rgba(220,38,38,0.9)", color: "#fff",
                fontSize: "0.74rem", fontWeight: 700, cursor: "pointer", whiteSpace: "nowrap",
              }}
            >
              <DoorOpen size={14} />
              <span>{t("Leave meeting")}</span>
            </button>
          }
          alertBanner={error ? (
            <div role="alert" style={{ padding: "0.5rem 0.9rem", background: "rgba(185,28,28,0.92)", color: "#fff", fontSize: "0.78rem", fontWeight: 600 }}>
              {t(error)}
            </div>
          ) : undefined}
          viewOptions={[
            { id: "speaker", label: t("Speaker") },
            { id: "gallery", label: t("Gallery") },
          ]}
          activeView={viewMode}
          onViewChange={id => setViewMode(id as "speaker" | "gallery")}
          stageContent={
            <LiveMeetingMedia
              meetingId="quick-guest"
              layout={viewMode}
              micOn={micOn}
              camOn={camOn}
              sharing={sharing}
              onMicChange={setMicOn}
              onCamChange={setCamOn}
              onSharingChange={setSharing}
              requestAdmission={requestAdmission}
              onPresence={onPresence}
              confirmPresence={confirmPresence}
              onParticipants={onParticipants}
              initialMicDeviceId={micDevice}
              initialCameraDeviceId={cameraDevice}
              translate={t}
            />
          }
          dockContent={
            <>
              <MeetingDockButton
                active={micOn}
                danger={!micOn}
                pressed={micOn}
                onClick={() => setMicOn(value => !value)}
                ariaLabel={t(micOn ? "Mute microphone" : "Unmute microphone")}
                label={t(micOn ? "Mute" : "Unmute")}
              >
                {micOn ? <Mic size={18} /> : <MicOff size={18} />}
              </MeetingDockButton>
              <MeetingDockButton
                active={camOn}
                danger={!camOn}
                pressed={camOn}
                onClick={() => setCamOn(value => !value)}
                ariaLabel={t(camOn ? "Turn camera off" : "Turn camera on")}
                label={t(camOn ? "Camera" : "Camera off")}
              >
                {camOn ? <Video size={18} /> : <VideoOff size={18} />}
              </MeetingDockButton>
              <MeetingDockButton
                active={sharing}
                pressed={sharing}
                onClick={() => setSharing(value => !value)}
                ariaLabel={t(sharing ? "Stop screen sharing" : "Share screen")}
                label={t(sharing ? "Stop sharing" : "Share screen")}
              >
                {sharing ? <MonitorOff size={18} /> : <Monitor size={18} />}
              </MeetingDockButton>
              <span
                style={{
                  display: "inline-flex", alignItems: "center", gap: "0.35rem",
                  padding: "0.32rem 0.65rem", borderRadius: 9999,
                  background: "#162236", border: "1px solid #26364d",
                  color: "#cbd5e1", fontSize: "0.72rem", fontWeight: 600, whiteSpace: "nowrap",
                }}
              >
                <Users size={14} /> {participants.length} {t("Online")}
              </span>
            </>
          }
          dockLeaveButton={
            <button
              type="button"
              className="convay-live-leave"
              onClick={leave}
              style={{
                display: "inline-flex", alignItems: "center", gap: "0.4rem",
                padding: "0.52rem 1rem", borderRadius: 10, border: "none",
                background: "#ef4444", color: "#fff", fontSize: "0.78rem", fontWeight: 700, cursor: "pointer",
              }}
            >
              <PhoneOff size={15} />
              <span>{t("Leave")}</span>
            </button>
          }
          mobileDockContent={
            <>
              <button
                type="button"
                className={`convay-mobile-dock-btn${!micOn ? " is-danger" : " is-active"}`}
                onClick={() => setMicOn(value => !value)}
                aria-label={t(micOn ? "Mute microphone" : "Unmute microphone")}
              >
                <span className="convay-mobile-dock-btn__circle">{micOn ? <Mic size={19} /> : <MicOff size={19} />}</span>
                <span>{t(micOn ? "Mute" : "Unmute")}</span>
              </button>
              <button
                type="button"
                className={`convay-mobile-dock-btn${!camOn ? " is-danger" : " is-active"}`}
                onClick={() => setCamOn(value => !value)}
                aria-label={t(camOn ? "Turn camera off" : "Turn camera on")}
              >
                <span className="convay-mobile-dock-btn__circle">{camOn ? <Video size={19} /> : <VideoOff size={19} />}</span>
                <span>{t(camOn ? "Video" : "Cam Off")}</span>
              </button>
              <button
                type="button"
                className={`convay-mobile-dock-btn${sharing ? " is-active" : ""}`}
                onClick={() => setSharing(value => !value)}
                aria-label={t(sharing ? "Stop screen sharing" : "Share screen")}
              >
                <span className="convay-mobile-dock-btn__circle">{sharing ? <MonitorOff size={19} /> : <Monitor size={19} />}</span>
                <span>{t(sharing ? "Stop" : "Share")}</span>
              </button>
              <button
                type="button"
                className="convay-mobile-dock-btn is-leave"
                onClick={leave}
                aria-label={t("Leave meeting")}
              >
                <span className="convay-mobile-dock-btn__circle"><PhoneOff size={19} /></span>
                <span>{t("Leave")}</span>
              </button>
            </>
          }
        />
      </div>
    );
  }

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
  </main>;
}
