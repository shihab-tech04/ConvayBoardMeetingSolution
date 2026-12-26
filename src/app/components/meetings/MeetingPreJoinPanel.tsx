import React from "react";
import { useState, useEffect, useRef } from "react";
import {
  Mic, MicOff, Video, VideoOff,
  Calendar, Clock, MapPin, Users,
  AlertCircle, Wifi, UserCircle2,
  Building2, MonitorSmartphone,
} from "lucide-react";
import { PrimaryButton } from "../buttons/PrimaryButton";
import { SecondaryButton } from "../buttons/SecondaryButton";

export type PreJoinRole =
  | "Chairperson" | "Company Secretary" | "Board Member" | "Independent Director"
  | "Presenter" | "Observer" | "Guest" | "Administrator";

export interface MeetingPreJoinPanelProps {
  meeting?: {
    id?: string;
    meeting_title?: string;
    committee?: string;
    meeting_date?: string;
    start_time?: string;
    mode?: string;
    venue?: string;
    approval_status?: string;
  };
  initialRole: PreJoinRole;
  /** Media publish allowance mirrors the trusted issuer's saved meeting role. */
  publisherAllowed?: boolean;
  /** Never offer a join before the SQL live session can admit participants. */
  joinBlockedReason?: string;
  /** Server-verified start action. Super Admin uses the explicit override RPC. */
  onForceStart?: () => void;
  /** Available only when SQL permits audited Super Admin recovery. */
  onReopen?: () => void;
  startLabel?: string;
  forceStartBusy?: boolean;
  allowedRoles?: PreJoinRole[];
  onJoin: (options: { micOn: boolean; camOn: boolean; role: PreJoinRole }) => void;
  onBack: () => void;
}

// ── Helpers ────────────────────────────────────────────────────────────────────

const MODE_WORDS = new Set([
  "virtual", "online", "hybrid", "in person", "in-person", "physical", "face to face",
]);

function normalizeMode(raw?: string): string {
  if (!raw) return "Virtual";
  const key = raw.trim().toLowerCase();
  if (key === "virtual" || key === "online")                                 return "Virtual";
  if (key === "hybrid")                                                      return "Hybrid";
  if (key === "in person" || key === "in-person" || key === "physical" ||
      key === "face to face")                                                return "In Person";
  return raw;
}

function isRealVenue(text?: string): boolean {
  return !!text && !MODE_WORDS.has(text.trim().toLowerCase());
}

/** Convert "14:00" or "14:00:00" → "2:00 PM" */
function formatTime12h(raw?: string): string {
  if (!raw) return "";
  // Only treat supported 24-hour SQL times as verified meeting details.
  // parseInt alone accepted malformed values like "25:99" or "abc:30".
  const match = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(raw.trim());
  if (!match) return "";
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  const second = match[3] === undefined ? 0 : Number(match[3]);
  if (hour > 23 || minute > 59 || second > 59) return "";
  return `${hour % 12 || 12}:${match[2]} ${hour >= 12 ? "PM" : "AM"}`;
}

// ── Component ──────────────────────────────────────────────────────────────────

export function MeetingPreJoinPanel({
  meeting, initialRole, publisherAllowed, joinBlockedReason, onForceStart, onReopen, startLabel = "Force Start Now", forceStartBusy = false, onJoin, onBack,
}: MeetingPreJoinPanelProps) {
  const canPublishMedia = publisherAllowed ?? (initialRole !== "Observer" && initialRole !== "Guest");
  // Cameras and microphones are optional. Do not request device permissions
  // or publish tracks until the participant explicitly enables a device.
  const [micOn,   setMicOn]   = useState(false);
  const [camOn,   setCamOn]   = useState(false);
  useEffect(() => {
    if (!canPublishMedia) {
      setMicOn(false);
      setCamOn(false);
    }
  }, [canPublishMedia]);
  const [permErr, setPermErr] = useState("");
  const [cameraPreviewActive, setCameraPreviewActive] = useState(false);
  const videoRef  = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);

  useEffect(() => {
    let active = true;
    if (!camOn || !canPublishMedia) {
      setCameraPreviewActive(false);
      streamRef.current?.getTracks().forEach(track => track.stop());
      streamRef.current = null;
      if (videoRef.current) videoRef.current.srcObject = null;
      return;
    }
    // Permission may resolve after a camera-off click, navigation or unmount.
    // Never retain a stream from a no-longer-active preview request.
    if (typeof navigator.mediaDevices?.getUserMedia !== "function") {
      setCameraPreviewActive(false);
      setPermErr("Camera unavailable");
      setCamOn(false);
      return;
    }
    setCameraPreviewActive(false);
    void navigator.mediaDevices.getUserMedia({ video: true, audio: false })
      .then(stream => {
        if (!active) {
          stream.getTracks().forEach(track => track.stop());
          return;
        }
        streamRef.current = stream;
        if (videoRef.current) videoRef.current.srcObject = stream;
        setCameraPreviewActive(true);
        setPermErr("");
      })
      .catch(() => {
        if (!active) return;
        setCameraPreviewActive(false);
        setPermErr("Camera unavailable");
        setCamOn(false);
      });
    return () => {
      active = false;
      streamRef.current?.getTracks().forEach(track => track.stop());
      streamRef.current = null;
      if (videoRef.current) videoRef.current.srcObject = null;
    };
  }, [camOn, canPublishMedia]);

  const dateStr = meeting?.meeting_date
    ? new Date(meeting.meeting_date + "T12:00:00").toLocaleDateString("en-GB", {
        weekday: "long", day: "numeric", month: "long", year: "numeric",
      })
    : null;

  const timeStr = formatTime12h(meeting?.start_time);
  const mode    = normalizeMode(meeting?.mode);
  const venue   = isRealVenue(meeting?.venue) ? meeting!.venue! : undefined;

  const venueDisplay = venue
    ?? (mode === "Virtual" ? "Secure virtual meeting" : "Venue not specified");

  const ModeIcon = mode === "Virtual" ? Video
                 : mode === "Hybrid"  ? MonitorSmartphone
                 :                      Building2;

  const devicesAlreadyOff = !micOn && !camOn;
  const meetingClosed = new Set(["cancelled", "canceled", "rejected", "completed", "ended", "archived", "awaiting minutes", "minutes approved"])
    .has(String(meeting?.approval_status ?? "").trim().toLowerCase());

  return (
    <div className="meeting-prejoin">

      {/* ── Header ── */}
      <header className="meeting-prejoin__header">
        <div className="meeting-prejoin__header-inner">
          <button type="button" className="meeting-prejoin__back" onClick={onBack} aria-label="Back to Meetings">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M19 12H5M12 5l-7 7 7 7"/></svg>
            Back to Meetings
          </button>
          <span className="meeting-prejoin__header-label">Pre-join check</span>
        </div>
      </header>

      {/* ── Workspace ── */}
      <div className="meeting-prejoin__layout">
        <div className="meeting-prejoin__grid">

          {/* ══ Left column ══ */}
          <div className="meeting-prejoin__preview">

            {/* Camera well */}
            <div className="meeting-prejoin__camera-well" role="region" aria-label="Camera preview">

              {camOn ? (
                <video ref={videoRef} autoPlay playsInline muted className="meeting-prejoin__video" />
              ) : (
                <div className="meeting-prejoin__avatar-state">
                  <div className="meeting-prejoin__avatar" aria-hidden="true">
                    <UserCircle2 size={52} strokeWidth={1.3} />
                  </div>
                  <span className="meeting-prejoin__camera-off-label">Camera is off</span>
                </div>
              )}

              {/* Permission warning */}
              {permErr && (
                <div className="meeting-prejoin__alert" role="alert" aria-live="assertive">
                  <AlertCircle size={15} className="meeting-prejoin__alert-icon" aria-hidden="true" />
                  <div className="meeting-prejoin__alert-body">
                    <span className="meeting-prejoin__alert-title">Camera unavailable</span>
                    <span className="meeting-prejoin__alert-text">You can still join with your camera turned off.</span>
                  </div>
                </div>
              )}

              {/* Subscribe-only visitors must never request media capture. */}
              {!canPublishMedia && <p role="status" className="meeting-prejoin__alert-text">
                View-only meeting access — microphone, camera and screen sharing are unavailable for this role.
              </p>}
              {/* Device controls */}
              {canPublishMedia && <div className="meeting-prejoin__device-controls" role="group" aria-label="Device controls">
                <button
                  type="button"
                  className={`meeting-prejoin__dev-btn meeting-prejoin__dev-btn--${micOn ? "on" : "off"}`}
                  onClick={() => setMicOn(v => !v)}
                  aria-label={micOn ? "Mute microphone" : "Unmute microphone"}
                  aria-pressed={micOn}
                >
                  {micOn ? <Mic size={19} aria-hidden="true" /> : <MicOff size={19} aria-hidden="true" />}
                </button>
                <button
                  type="button"
                  className={`meeting-prejoin__dev-btn meeting-prejoin__dev-btn--${camOn ? "on" : "off"}`}
                  onClick={() => setCamOn(v => !v)}
                  aria-label={camOn ? "Turn off camera" : "Turn on camera"}
                  aria-pressed={camOn}
                >
                  {camOn ? <Video size={19} aria-hidden="true" /> : <VideoOff size={19} aria-hidden="true" />}
                </button>
              </div>}

            </div>

            {/* Device readiness tray */}
            <div className="meeting-prejoin__readiness-tray" role="region" aria-label="Device readiness">
              <div className="meeting-prejoin__tray-item">
                <div className="meeting-prejoin__tray-icon">
                  {micOn ? <Mic size={15} className="pj-icon-ok" aria-hidden="true" /> : <MicOff size={15} className="pj-icon-muted" aria-hidden="true" />}
                </div>
                <div className="meeting-prejoin__tray-info">
                  <span className="meeting-prejoin__tray-label">Microphone</span>
                  <span className={`meeting-prejoin__tray-state ${micOn ? "pj-ok" : "pj-muted"}`}>{micOn ? "Enabled on join" : "Muted · optional"}</span>
                </div>
              </div>

              <div className="meeting-prejoin__tray-sep" aria-hidden="true" />

              <div className="meeting-prejoin__tray-item">
                <div className="meeting-prejoin__tray-icon">
                  {camOn ? <Video size={15} className="pj-icon-ok" aria-hidden="true" /> : <VideoOff size={15} className="pj-icon-muted" aria-hidden="true" />}
                </div>
                <div className="meeting-prejoin__tray-info">
                  <span className="meeting-prejoin__tray-label">Camera</span>
                  <span className={`meeting-prejoin__tray-state ${camOn ? "pj-ok" : "pj-muted"}`}>{camOn ? (cameraPreviewActive ? "Preview active" : "Checking camera") : "Off · optional"}</span>
                </div>
              </div>

              <div className="meeting-prejoin__tray-sep" aria-hidden="true" />

              <div className="meeting-prejoin__tray-item">
                <div className="meeting-prejoin__tray-icon">
                  <Wifi size={15} className="pj-icon-ok" aria-hidden="true" />
                </div>
                <div className="meeting-prejoin__tray-info">
                  <span className="meeting-prejoin__tray-label">Connection</span>
                  <span className="meeting-prejoin__tray-state pj-off">Checked on join</span>
                </div>
              </div>
            </div>

          </div>

          {/* ══ Right column — meeting entry card ══ */}
          <div className="meeting-prejoin__card">
            <div className="meeting-prejoin__card-content">

              {/* Ready indicator */}
              <div className={`meeting-prejoin__context${meetingClosed ? " meeting-prejoin__context--closed" : ""}`}>
                <span className="meeting-prejoin__ready-dot" aria-hidden="true" />
                {meetingClosed ? "Meeting ended" : joinBlockedReason ? "Waiting for LiveKit meeting" : "Ready to join"}
              </div>

              {/* Title + governance body */}
              <div className="meeting-prejoin__heading-group">
                <h2 className="meeting-prejoin__title">
                  {meeting?.meeting_title ?? "Board Meeting"}
                </h2>
                {meeting?.committee && (
                  <div className="meeting-prejoin__committee">
                    <Users size={13} aria-hidden="true" />
                    {meeting.committee}
                  </div>
                )}
              </div>

              {/* Structured details grid */}
              <div className="meeting-prejoin__details">
                <span className="meeting-prejoin__details-label">Meeting details</span>
                <div className="meeting-prejoin__details-grid">
                  {dateStr && (
                    <div className="meeting-prejoin__detail-item">
                      <div className="meeting-prejoin__detail-icon">
                        <Calendar size={14} aria-hidden="true" />
                      </div>
                      <div className="meeting-prejoin__detail-content">
                        <span className="meeting-prejoin__detail-key">Date</span>
                        <span className="meeting-prejoin__detail-value">{dateStr}</span>
                      </div>
                    </div>
                  )}
                  {timeStr && (
                    <div className="meeting-prejoin__detail-item">
                      <div className="meeting-prejoin__detail-icon">
                        <Clock size={14} aria-hidden="true" />
                      </div>
                      <div className="meeting-prejoin__detail-content">
                        <span className="meeting-prejoin__detail-key">Time</span>
                        <span className="meeting-prejoin__detail-value">{timeStr}</span>
                      </div>
                    </div>
                  )}
                  <div className="meeting-prejoin__detail-item">
                    <div className="meeting-prejoin__detail-icon">
                      <ModeIcon size={14} aria-hidden="true" />
                    </div>
                    <div className="meeting-prejoin__detail-content">
                      <span className="meeting-prejoin__detail-key">Mode</span>
                      <span className="meeting-prejoin__detail-value">{mode}</span>
                    </div>
                  </div>
                  <div className="meeting-prejoin__detail-item">
                    <div className="meeting-prejoin__detail-icon">
                      <MapPin size={14} aria-hidden="true" />
                    </div>
                    <div className="meeting-prejoin__detail-content">
                      <span className="meeting-prejoin__detail-key">Venue</span>
                      <span className="meeting-prejoin__detail-value">{venueDisplay}</span>
                    </div>
                  </div>
                </div>
              </div>

            </div>

            {/* Admission is issued only after the host starts the SQL live session. */}
            {joinBlockedReason && <p role="status" aria-live="polite" className="meeting-prejoin__alert-text" style={{ margin: "0 0 0.5rem" }}>
              {joinBlockedReason}
            </p>}
            {/* These devices never gate a meeting start or authenticated join. */}
            <p className="meeting-prejoin__device-note">Camera and microphone are optional. You can join with both turned off.</p>
            {/* Actions — pushed to bottom */}
            <div className="meeting-prejoin__actions">
              {meetingClosed && onReopen && <PrimaryButton fullWidth size="lg" disabled={forceStartBusy} onClick={onReopen}>
                {forceStartBusy ? "Reopening meeting…" : "Reopen Meeting"}
              </PrimaryButton>}
              {joinBlockedReason && !meetingClosed && onForceStart && <PrimaryButton fullWidth size="lg" disabled={forceStartBusy} onClick={onForceStart}>
                {forceStartBusy ? "Starting LiveKit meeting…" : startLabel}
              </PrimaryButton>}
              <PrimaryButton fullWidth size="lg" disabled={Boolean(joinBlockedReason)} onClick={() => onJoin({
                micOn: canPublishMedia && micOn,
                camOn: canPublishMedia && camOn,
                role: initialRole,
              })}>
                Join Meeting
              </PrimaryButton>
              {canPublishMedia && !devicesAlreadyOff && (
                <SecondaryButton fullWidth size="lg" disabled={Boolean(joinBlockedReason)} onClick={() => onJoin({ micOn: false, camOn: false, role: initialRole })}>
                  Join with devices off
                </SecondaryButton>
              )}
            </div>

          </div>
        </div>
      </div>
    </div>
  );
}
