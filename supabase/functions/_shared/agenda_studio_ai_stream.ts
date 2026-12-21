type Json = Record<string, unknown>;
type Provider = "gemini" | "openai";
const object = (v: unknown): v is Json => !!v && typeof v === "object" && !Array.isArray(v);
const invalid = () => new Error("Incomplete AI response. Partial output was discarded.");
const encoder = new TextEncoder();

// Provider frames may be split across network reads, including inside UTF-8 characters.
async function* providerFrames(body: ReadableStream<Uint8Array>, signal: AbortSignal) {
  const reader = body.getReader();
  const onAbort = () => { void reader.cancel().catch(() => undefined); };
  signal.addEventListener("abort", onAbort, { once: true });
  if (signal.aborted) onAbort();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let buffer = "", data: string[] = [], bytes = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.length;
      if (bytes > 1048576) throw invalid();
      buffer += decoder.decode(value, { stream: true });
      if (buffer.length > 131072) throw invalid();
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        if (line === "") {
          if (data.length) { yield data.join("\n"); data = []; }
        } else if (line.startsWith("data:")) {
          data.push(line.slice(5).replace(/^ /, ""));
          if (data.join("\n").length > 131072) throw invalid();
        } else if (!line.startsWith(":") && !/^(event|id|retry):/.test(line)) {
          throw invalid();
        }
      }
    }
    buffer += decoder.decode();
    if (buffer.trim() || data.length) throw invalid();
  } finally {
    signal.removeEventListener("abort", onAbort);
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export function streamAgendaSuggestion(options: {
  response: Response;
  provider: Provider;
  requestId: string;
  abort: AbortController;
  check: () => Promise<unknown>;
  finish: () => Promise<unknown>;
  cleanup: () => Promise<void>;
}): Response {
  const { response, provider, requestId, abort, check, finish, cleanup } = options;
  if (!response.body) throw invalid();
  const body = response.body;
  let cancelled = false;
  const frame = (value: unknown) => encoder.encode("data: " + JSON.stringify(value) + "\n\n");
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const run = async () => {
        let text = "", stopped = false, doneMarker = false, lastCheck = 0;
        try {
          for await (const raw of providerFrames(body, abort.signal)) {
            if (abort.signal.aborted) throw invalid();
            if (raw === "[DONE]") {
              if (provider !== "openai" || !stopped || doneMarker) throw invalid();
              doneMarker = true;
              break;
            }
            let data: unknown;
            try { data = JSON.parse(raw); } catch { throw invalid(); }
            if (!object(data) || data.error) throw invalid();
            let delta = "";
            const wasStopped = stopped;
            if (provider === "gemini") {
              if (object(data.promptFeedback) && data.promptFeedback.blockReason) throw invalid();
              const candidate = Array.isArray(data.candidates) ? data.candidates[0] : undefined;
              if (candidate === undefined && object(data.usageMetadata)) continue;
              if (!object(candidate)) throw invalid();
              if (object(candidate.content) && Array.isArray(candidate.content.parts)) {
                for (const part of candidate.content.parts) {
                  if (object(part) && part.thought !== true && typeof part.text === "string") delta += part.text;
                }
              }
              if (candidate.finishReason !== undefined) {
                if (candidate.finishReason !== "STOP") throw invalid();
                stopped = true;
              }
            } else {
              if (!Array.isArray(data.choices)) throw invalid();
              const choice = data.choices[0];
              if (choice === undefined && data.choices.length === 0) continue;
              if (!object(choice)) throw invalid();
              if (object(choice.delta)) {
                if (choice.delta.refusal) throw invalid();
                if (typeof choice.delta.content === "string") delta = choice.delta.content;
              }
              if (choice.finish_reason !== null && choice.finish_reason !== undefined) {
                if (choice.finish_reason !== "stop") throw invalid();
                stopped = true;
              }
            }
            if (delta) {
              if (wasStopped) throw invalid();
              text += delta;
              if (Array.from(text).length > 24000) throw invalid();
              if (!lastCheck || Date.now() - lastCheck >= 750) {
                if (await check() !== true) throw new Error("AI authorization changed. Generate again.");
                lastCheck = Date.now();
              }
              if (abort.signal.aborted) throw invalid();
              controller.enqueue(frame({ requestId, deltaText: delta }));
            }
          }
          if (!stopped || (provider === "openai" && !doneMarker) || !text.trim() || abort.signal.aborted) throw invalid();
          if (await finish() !== true) throw new Error("AI authorization changed. Generate again.");
          if (abort.signal.aborted) throw invalid();
          controller.enqueue(encoder.encode("data: [DONE]\n\n"));
        } catch {
          if (!cancelled) {
            try { controller.enqueue(frame({ requestId, error: "AI response was interrupted or authorization changed. Partial output was discarded." })); } catch { /* consumer closed */ }
          }
          abort.abort();
        } finally {
          await cleanup().catch(() => undefined);
          if (!cancelled) { try { controller.close(); } catch { /* consumer closed */ } }
        }
      };
      void run();
    },
    cancel() { cancelled = true; abort.abort(); },
  });
  return new Response(stream, { headers: {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-store, no-transform",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "authorization,apikey,content-type,x-client-info",
    "X-Accel-Buffering": "no",
  } });
}
