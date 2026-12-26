import { createAgendaAiHandler } from "../../functions/_shared/agenda_studio_ai_gateway.ts";
import { computeContentDigest } from "../../functions/_shared/agenda_studio_ai_fingerprint.ts";
function assert(x: unknown, message = "assertion failed"): asserts x { if (!x) throw new Error(message); }
const actor = "11111111-1111-4111-8111-111111111111";
const saved = "<p>Saved</p>";
const payload = {
  requestId: "stream-1", agendaId: "root", versionNumber: 1, itemId: "item",
  action: "improve_writing", message: "Improve", contextScope: "current_item",
  provider: "gemini", model: "fixture", expectedRevision: "2",
  contentFingerprint: computeContentDigest(saved), itemContext: { currentDescription: saved }, stream: true,
};
const encoder = new TextEncoder();
const event = (x: unknown) => "data: " + (typeof x === "string" ? x : JSON.stringify(x)) + "\n\n";
const gem = (text: string, stop = false) => ({ candidates: [{ content: { parts: [{ text }] }, ...(stop ? { finishReason: "STOP" } : {}) }] });
function fixture(provider: "gemini" | "openai", body: ReadableStream<Uint8Array>, options: { check?: boolean; finish?: boolean } = {}) {
  const calls: Array<[string, unknown]> = [];
  const handler = createAgendaAiHandler({
    models: [{ provider, model: "fixture", key: "test" }],
    authenticate: async () => actor,
    rpc: async (name, args) => {
      calls.push([name, args.p_verify]);
      if (name === "convay_agenda_ai_models") return [{ provider, model: "fixture" }];
      if (name === "convay_agenda_ai_begin") return { item_revision: "2", context: { currentDescription: saved } };
      if (name === "convay_agenda_ai_check") return options.check ?? true;
      if (name === "convay_agenda_ai_finish") return args.p_verify === true && (options.finish ?? true);
      throw new Error("unexpected RPC");
    },
    providerFetch: async (url, init) => {
      if (provider === "gemini") assert(String(url).includes(":streamGenerateContent?alt=sse"));
      else assert(JSON.parse(String(init?.body)).stream === true);
      return new Response(body, { headers: { "Content-Type": "text/event-stream" } });
    },
  });
  const post = () => handler(new Request("https://local/ai", {
    method: "POST", headers: { authorization: "Bearer test" }, body: JSON.stringify({ ...payload, provider }),
  }));
  return { post, calls };
}
function bodyOf(s: string) {
  return new ReadableStream<Uint8Array>({ start(c) { c.enqueue(encoder.encode(s)); c.close(); } });
}
Deno.test("Gemini streams before completion and hides thought parts", async () => {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const source = new ReadableStream<Uint8Array>({ start(c) { controller = c; } });
  const f = fixture("gemini", source);
  const response = await f.post();
  assert(response.headers.get("content-type")?.includes("text/event-stream"));
  const reader = response.body!.getReader();
  const first = encoder.encode(event({ candidates: [{ content: { parts: [{ thought: true, text: "hidden" }, { text: "বাংলা " }] } }] }));
  // Split inside a multibyte character.
  controller.enqueue(first.slice(0, 65)); controller.enqueue(first.slice(65));
  const chunk = new TextDecoder().decode((await reader.read()).value);
  assert(chunk.includes("বাংলা") && !chunk.includes("hidden"));
  assert(!f.calls.some(([name]) => name === "convay_agenda_ai_finish"));
  controller.enqueue(encoder.encode(event(gem("text", true)))); controller.close();
  let rest = "";
  while (true) { const r = await reader.read(); if (r.done) break; rest += new TextDecoder().decode(r.value); }
  assert(rest.includes("text") && rest.includes("[DONE]"));
  assert(f.calls.some(([name, verify]) => name === "convay_agenda_ai_finish" && verify === true));
});
Deno.test("revoked authorization, stale completion, refusal and malformed frames fail closed", async () => {
  for (const [source, opts] of [
    [event(gem("text", true)), { check: false }],
    [event(gem("text", true)), { finish: false }],
    [event({ candidates: [{ finishReason: "SAFETY", content: { parts: [{ text: "unsafe" }] } }] }), {}],
    ["data: {broken}\n\n", {}],
    [event(gem("partial")), {}],
  ] as Array<[string, { check?: boolean; finish?: boolean }]>) {
    const f = fixture("gemini", bodyOf(source), opts);
    const text = await (await f.post()).text();
    assert(text.includes('"error"') && !text.includes("[DONE]"));
    assert(f.calls.some(([name, verify]) => name === "convay_agenda_ai_finish" && verify === false));
  }
});
Deno.test("cancelling the client stream closes the provider and releases its lease", async () => {
  let cancelled = false, controller!: ReadableStreamDefaultController<Uint8Array>;
  const source = new ReadableStream<Uint8Array>({
    start(c) { controller = c; },
    cancel() { cancelled = true; },
  });
  const f = fixture("gemini", source);
  const reader = (await f.post()).body!.getReader();
  controller.enqueue(encoder.encode(event(gem("first"))));
  assert(!(await reader.read()).done);
  await reader.cancel();
  for (let i = 0; i < 50 && !f.calls.some(([name, verify]) => name === "convay_agenda_ai_finish" && verify === false); i++) {
    await new Promise(resolve => setTimeout(resolve, 1));
  }
  assert(cancelled && f.calls.some(([name, verify]) => name === "convay_agenda_ai_finish" && verify === false));
});

Deno.test("provider rejection returns a safe error and releases its lease", async () => {
  const finishes: unknown[] = [];
  const warnings: string[] = [];
  const originalWarn = console.warn;
  console.warn = (...args: unknown[]) => { warnings.push(args.map(String).join(" ")); };
  try {
    const handler = createAgendaAiHandler({
      models: [{ provider: "gemini", model: "fixture", key: "secret-key" }],
      authenticate: async () => actor,
      rpc: async (name, args) => {
        if (name === "convay_agenda_ai_models") return [{ provider: "gemini", model: "fixture" }];
        if (name === "convay_agenda_ai_begin") return { item_revision: "2", context: { currentDescription: saved } };
        if (name === "convay_agenda_ai_finish") { finishes.push(args.p_verify); return true; }
        throw new Error("unexpected RPC");
      },
      providerFetch: async () => Response.json({ error: { message: "private provider detail" } }, { status: 503 }),
    });
    const response = await handler(new Request("https://local/ai", {
      method: "POST", headers: { authorization: "Bearer test" }, body: JSON.stringify(payload),
    }));
    const body = await response.text();
    assert(response.status === 503 && !body.includes("private provider detail"));
    assert(finishes.includes(false));
    assert(warnings.some(w => w.includes('"httpStatus":503')));
    assert(!warnings.join("").includes("secret-key") && !warnings.join("").includes("private provider detail"));
  } finally { console.warn = originalWarn; }
});
