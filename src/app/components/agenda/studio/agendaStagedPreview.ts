type PreviewWindow = {
  opener: unknown;
  closed: boolean;
  location: { replace: (url: string) => void };
  close: () => void;
};

type PreviewResolution = { ok: boolean; downloadUrl?: string };

type PreviewOptions = {
  fileName: string;
  openWindow?: () => PreviewWindow | null;
  fetchFile?: (url: string, init: RequestInit) => Promise<Response>;
  createObjectUrl?: (blob: Blob) => string;
  saveFile?: (url: string, name: string) => void;
  revokeLater?: (url: string) => void;
};

const maxAttachmentBytes = 15 * 1024 * 1024;
const inlineTypes = new Map([
  ["application/pdf", "application/pdf"],
  ["text/plain", "text/plain;charset=utf-8"],
  ["text/csv", "text/plain;charset=utf-8"],
  ["text/markdown", "text/plain;charset=utf-8"],
  ["application/json", "text/plain;charset=utf-8"],
  ["image/png", "image/png"],
  ["image/jpeg", "image/jpeg"],
  ["image/webp", "image/webp"],
  ["image/gif", "image/gif"],
]);

export function safeAgendaAttachmentName(name: string): string {
  return name.split(/[\\/]/).pop()?.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 180) || "attachment";
}

function saveAttachment(url: string, name: string) {
  const link = document.createElement("a");
  link.href = url;
  link.download = safeAgendaAttachmentName(name);
  link.rel = "noopener";
  document.body.appendChild(link);
  link.click();
  link.remove();
}

// Open during the click, then read the authorized transfer response. The
// transfer endpoint forces downloads, so supported formats use a local blob
// for display. Other formats retain their filename when downloaded.
export async function openStagedAgendaPreview(
  resolve: () => Promise<PreviewResolution>,
  options: PreviewOptions,
): Promise<"opened" | "downloaded" | "blocked" | "failed" | "closed"> {
  const openWindow = options.openWindow ?? (() => window.open("about:blank", "_blank"));
  const preview = openWindow();
  if (!preview) return "blocked";
  try {
    preview.opener = null;
    const result = await resolve();
    if (preview.closed) return "closed";
    if (!result.ok || !result.downloadUrl) {
      preview.close();
      return "failed";
    }
    const fetchFile = options.fetchFile ?? ((url, init) => fetch(url, init));
    const response = await fetchFile(result.downloadUrl, {
      method: "GET", credentials: "omit", redirect: "error", cache: "no-store", referrerPolicy: "no-referrer",
    });
    if (!response.ok) throw new Error("Attachment transfer failed.");
    const length = response.headers.get("content-length");
    if (length && (!/^\d+$/.test(length) || Number(length) > maxAttachmentBytes)) {
      throw new Error("Attachment exceeds the preview limit.");
    }
    const bytes = await response.blob();
    if (!bytes.size || bytes.size > maxAttachmentBytes) throw new Error("Invalid attachment size.");
    if (preview.closed) return "closed";
    const mime = (response.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
    const inlineType = inlineTypes.get(mime);
    // HTML, SVG and other active formats are always downloaded.
    const blob = inlineType ? new Blob([bytes], { type: inlineType }) : bytes;
    const createObjectUrl = options.createObjectUrl ?? ((value) => URL.createObjectURL(value));
    const revokeLater = options.revokeLater ?? ((url) => {
      window.setTimeout(() => URL.revokeObjectURL(url), 5 * 60 * 1000);
    });
    const url = createObjectUrl(blob);
    revokeLater(url);
    if (inlineType) {
      preview.location.replace(url);
      return "opened";
    }
    preview.close();
    (options.saveFile ?? saveAttachment)(url, safeAgendaAttachmentName(options.fileName));
    return "downloaded";
  } catch {
    if (!preview.closed) preview.close();
    return "failed";
  }
}
