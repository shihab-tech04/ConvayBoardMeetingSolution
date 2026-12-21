// A credential-free probe of the configured renderer. No agenda data crosses this boundary.
export type AgendaRendererReadiness = "ready" | "starting" | "unavailable";

export function createAgendaRendererReadiness(config: { origin: string; fetcher?: typeof fetch }) {
  const url = new URL(config.origin);
  if (url.protocol !== "https:" || url.origin !== config.origin || url.username || url.password) {
    throw Error("Invalid trusted renderer origin");
  }
  const send = config.fetcher ?? fetch;
  return async (): Promise<AgendaRendererReadiness> => {
    try {
      const response = await send(url.origin + "/readyz", {
        method: "GET", redirect: "error", signal: AbortSignal.timeout(5000),
      });
      if (!response.headers.get("content-type")?.includes("application/json")) {
        await response.body?.cancel();
        return response.status >= 500 ? "starting" : "unavailable";
      }
      const reader = response.body?.getReader();
      if (!reader) return "unavailable";
      const chunks: Uint8Array[] = [];
      let size = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.length;
          if (size > 4096) { await reader.cancel(); return "unavailable"; }
          chunks.push(value);
        }
      } finally { reader.releaseLock(); }
      const body = new Uint8Array(size);
      let offset = 0;
      for (const chunk of chunks) { body.set(chunk, offset); offset += chunk.length; }
      const state = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body))?.status;
      if (response.ok && state === "ready") return "ready";
      if (state === "certification_failed" || state === "configuration_required") return "unavailable";
      if (state === "checking" || response.status >= 500) return "starting";
      return "unavailable";
    } catch {
      return "starting";
    }
  };
}
