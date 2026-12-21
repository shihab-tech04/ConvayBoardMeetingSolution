// Wait before dispatching a submission so a cold renderer cannot create an ambiguous write.
type ReadinessResult = "ready" | "unavailable" | "timeout" | "aborted" | "auth";
type Options = {
  request: (signal: AbortSignal) => Promise<Response>;
  signal?: AbortSignal;
  onWaiting?: (waiting: boolean) => void;
  now?: () => number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  timeoutMs?: number;
};

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) { resolve(); return; }
    const finish = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    signal?.addEventListener("abort", finish, { once: true });
  });
}

export async function waitForAgendaRenderer(options: Options): Promise<ReadinessResult> {
  const now = options.now ?? Date.now;
  const pause = options.sleep ?? sleep;
  const deadline = now() + (options.timeoutMs ?? 210_000);
  let delay = 3000;
  options.onWaiting?.(true);
  try {
    while (now() < deadline) {
      if (options.signal?.aborted) return "aborted";
      const attempt = new AbortController();
      const abort = () => attempt.abort();
      options.signal?.addEventListener("abort", abort, { once: true });
      const timer = setTimeout(abort, Math.max(1, Math.min(12_000, deadline - now())));
      try {
        const response = await options.request(attempt.signal);
        const body = await response.json() as { status?: unknown };
        if (response.ok && body?.status === "ready") return options.signal?.aborted ? "aborted" : "ready";
        if (body?.status !== "starting") return "unavailable";
      } catch (error) {
        if (options.signal?.aborted) return "aborted";
        const status = (error as { httpStatus?: number } | null)?.httpStatus;
        if (status === 401 || status === 403 || (error instanceof Error && /session expired/i.test(error.message))) return "auth";
        if (status && status < 500 && status !== 429) return "unavailable";
      } finally {
        clearTimeout(timer);
        options.signal?.removeEventListener("abort", abort);
      }
      if (options.signal?.aborted) return "aborted";
      const remaining = deadline - now();
      if (remaining > 0) await pause(Math.min(delay, remaining), options.signal);
      delay = Math.min(delay + 2000, 10_000);
    }
    return options.signal?.aborted ? "aborted" : "timeout";
  } finally {
    options.onWaiting?.(false);
  }
}
