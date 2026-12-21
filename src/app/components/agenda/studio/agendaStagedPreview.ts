type PreviewWindow = {
  opener: unknown;
  closed: boolean;
  location: { replace: (url: string) => void };
  close: () => void;
};

type PreviewResolution = { ok: boolean; downloadUrl?: string };

// Open synchronously during the click so browsers allow the new tab. The
// resolver supplies only URLs that have passed the private storage policy.
export async function openStagedAgendaPreview(
  resolve: () => Promise<PreviewResolution>,
  openWindow: () => PreviewWindow | null = () => window.open("about:blank", "_blank"),
): Promise<"opened" | "blocked" | "failed" | "closed"> {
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
    preview.location.replace(result.downloadUrl);
    return "opened";
  } catch {
    if (!preview.closed) preview.close();
    return "failed";
  }
}
