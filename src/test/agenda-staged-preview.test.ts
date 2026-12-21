import { describe, expect, it, vi } from "vitest";
import { openStagedAgendaPreview, safeAgendaAttachmentName } from "../app/components/agenda/studio/agendaStagedPreview";

function makePreview() {
  return { opener: {} as unknown, closed: false, location: { replace: vi.fn() }, close: vi.fn() };
}

function makeOptions(mime = "text/plain") {
  const preview = makePreview();
  const fetchFile = vi.fn(async () => new Response("attachment content", { headers: { "content-type": mime } }));
  const createObjectUrl = vi.fn(() => "blob:local-preview");
  const saveFile = vi.fn();
  const revokeLater = vi.fn();
  const openWindow = vi.fn(() => preview);
  return { preview, fetchFile, createObjectUrl, saveFile, revokeLater, openWindow, fileName: "Board paper.txt" };
}

const resolve = async () => ({ ok: true, downloadUrl: "https://storage.example.test/signed" });

describe("private agenda attachment preview", () => {
  it("opens during the click and displays a local blob for safe formats", async () => {
    const options = makeOptions();
    let finish!: (value: { ok: boolean; downloadUrl: string }) => void;
    const pending = new Promise<{ ok: boolean; downloadUrl: string }>((done) => { finish = done; });
    const result = openStagedAgendaPreview(() => pending, options);
    expect(options.openWindow).toHaveBeenCalledOnce();
    expect(options.preview.opener).toBeNull();
    expect(options.fetchFile).not.toHaveBeenCalled();
    finish({ ok: true, downloadUrl: "https://storage.example.test/signed" });
    expect(await result).toBe("opened");
    expect(options.fetchFile).toHaveBeenCalledWith("https://storage.example.test/signed", {
      method: "GET", credentials: "omit", redirect: "error", cache: "no-store", referrerPolicy: "no-referrer",
    });
    expect(options.createObjectUrl.mock.calls[0]?.[0]).toMatchObject({ type: "text/plain;charset=utf-8" });
    expect(options.preview.location.replace).toHaveBeenCalledWith("blob:local-preview");
    expect(options.revokeLater).toHaveBeenCalledWith("blob:local-preview");
  });

  it.each(["application/pdf", "image/png", "image/jpeg", "image/webp", "image/gif"])(
    "previews %s in a local tab", async (mime) => {
      const options = makeOptions(mime);
      expect(await openStagedAgendaPreview(resolve, options)).toBe("opened");
      expect(options.preview.location.replace).toHaveBeenCalledWith("blob:local-preview");
      expect(options.saveFile).not.toHaveBeenCalled();
    },
  );

  it.each(["text/html", "image/svg+xml", "application/vnd.ms-excel", "application/octet-stream"])(
    "downloads %s with a safe filename", async (mime) => {
      const options = { ...makeOptions(mime), fileName: "../private/Board paper.xlsx" };
      expect(await openStagedAgendaPreview(resolve, options)).toBe("downloaded");
      expect(options.preview.close).toHaveBeenCalledOnce();
      expect(options.preview.location.replace).not.toHaveBeenCalled();
      expect(options.saveFile).toHaveBeenCalledWith("blob:local-preview", "Board paper.xlsx");
    },
  );

  it("closes the empty tab on errors, and handles blocked or closed tabs", async () => {
    const options = makeOptions();
    expect(await openStagedAgendaPreview(async () => ({ ok: false }), options)).toBe("failed");
    expect(options.preview.close).toHaveBeenCalledOnce();
    const bad = makeOptions();
    bad.fetchFile.mockRejectedValueOnce(new Error("network"));
    expect(await openStagedAgendaPreview(resolve, bad)).toBe("failed");
    expect(bad.preview.close).toHaveBeenCalledOnce();
    const blocked = makeOptions();
    expect(await openStagedAgendaPreview(resolve, { ...blocked, openWindow: () => null })).toBe("blocked");
    expect(blocked.fetchFile).not.toHaveBeenCalled();
    const closed = makeOptions();
    closed.preview.closed = true;
    expect(await openStagedAgendaPreview(resolve, closed)).toBe("closed");
    expect(closed.fetchFile).not.toHaveBeenCalled();
  });

  it("rejects oversized and unsuccessful transfers", async () => {
    const options = makeOptions();
    options.fetchFile.mockResolvedValueOnce(new Response("x", { headers: { "content-length": "15728641" } }));
    expect(await openStagedAgendaPreview(resolve, options)).toBe("failed");
    const denied = makeOptions();
    denied.fetchFile.mockResolvedValueOnce(new Response("denied", { status: 403 }));
    expect(await openStagedAgendaPreview(resolve, denied)).toBe("failed");
    expect(denied.createObjectUrl).not.toHaveBeenCalled();
  });

  it("removes path and control characters from download names", () => {
    expect(safeAgendaAttachmentName("C:\\private\\report.pdf")).toBe("report.pdf");
    expect(safeAgendaAttachmentName("")).toBe("attachment");
  });
});
