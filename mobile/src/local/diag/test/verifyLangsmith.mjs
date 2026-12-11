// Run via `npm run test:local` (needs the loader). LangSmith run builder + opt-in tracing.
process.env.EXPO_PUBLIC_LANGSMITH_API_KEY = "ls-test-key";
process.env.EXPO_PUBLIC_LANGSMITH_PROJECT = "ASE3-test";

import assert from "node:assert/strict";

import { buildRuns, clip, dottedStamp, uuidFromBytes } from "../langsmithBuild.ts";
import { getLangsmithPref, isLangsmithEnabled, langsmithConfigured, setLangsmithFetch, setLangsmithPref, startTurnTrace } from "../langsmith.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

// ---- pure builder ----
assert.match(uuidFromBytes(new Uint8Array(16).fill(255)), UUID);
assert.match(uuidFromBytes(new Uint8Array(16)), UUID);
assert.equal(dottedStamp(Date.UTC(2026, 11, 4, 9, 5, 7, 42)), "20261204T090507042000Z");
assert.equal(clip("x".repeat(3000)).length < 2100, true);
assert.deepEqual(clip({ a: ["ok", 1], b: null }), { a: ["ok", 1], b: null });

let n = 0;
const ids = () => uuidFromBytes(Uint8Array.from({ length: 16 }, (_, i) => (n * 16 + i) % 256)) && `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
const t0 = Date.UTC(2026, 11, 4, 16, 0, 0, 0);
const runs = buildRuns(
  { start: t0, end: t0 + 5000, inputs: { message: "hola" }, outputs: { response: "listo" }, metadata: { provider: "cloud" } },
  [
    { kind: "llm", name: "gemini", start: t0 + 100, end: t0 + 2000, inputs: { messages: [] }, outputs: { content: "" } },
    { kind: "tool", name: "create_reminder", start: t0 + 2000, end: t0 + 2100, inputs: { arguments: { message: "x" } }, outputs: { error: "boom" }, error: "boom" },
  ],
  "ASE3-test",
  ids,
);
assert.equal(runs.length, 3);
const [root, llm, tool] = runs;
assert.equal(root.run_type, "chain");
assert.equal(root.trace_id, root.id);
assert.equal(root.session_name, "ASE3-test");
assert.equal(root.dotted_order, "20261204T160000000000Z" + root.id);
assert.equal(llm.parent_run_id, root.id);
assert.equal(llm.trace_id, root.id);
assert.ok(llm.dotted_order.startsWith(root.dotted_order + "."), "children extend the parent's dotted_order");
assert.ok(tool.dotted_order > llm.dotted_order, "later spans sort after earlier ones");
assert.equal(tool.error, "boom");
assert.equal(llm.run_type, "llm");
assert.equal(root.extra.metadata.provider, "cloud");
assert.equal(new Set(runs.map((r) => r.id)).size, 3);

// ---- opt-in: configured but OFF by default -> a no-op that never touches the network ----
assert.equal(langsmithConfigured(), true);
assert.equal(getLangsmithPref(), false);
assert.equal(isLangsmithEnabled(), false);
const posts = [];
setLangsmithFetch(async (url, init) => {
  posts.push({ url, init, body: JSON.parse(init.body) });
  return { ok: true, status: 200 };
});
const off = startTurnTrace({ message: "secreto", provider: "cloud", onboarding: false });
off.finish("x");
off.fail(new Error("x"));
await new Promise((r) => setTimeout(r, 20));
assert.equal(posts.length, 0, "tracing is off by default: nothing is sent");

// ---- enabled: one batch with root + llm + tool, key in the header ----
setLangsmithPref(true);
assert.equal(isLangsmithEnabled(), true);
const metrics = { ttftMs: 5, totalMs: 9, promptTokens: 10, cachedTokens: 2, predictedTokens: 3 };
const tr = startTurnTrace({ message: "recuerdame", provider: "cloud", onboarding: false });
tr.llm(true, [{ role: "user", content: "recuerdame" }], { content: "", toolCalls: [{ name: "create_reminder", arguments: { message: "x" } }], metrics }, 1, 2);
tr.tools([{ name: "create_reminder", arguments: { message: "x" } }], [{ error: "fallo" }], 2, 3);
tr.finish("Listo");
tr.finish("otra vez"); // idempotent
await new Promise((r) => setTimeout(r, 20));
assert.equal(posts.length, 1);
assert.equal(posts[0].url, "https://api.smith.langchain.com/runs/batch");
assert.equal(posts[0].init.headers["x-api-key"], "ls-test-key");
assert.ok(!posts[0].url.includes("ls-test-key"));
const sent = posts[0].body.post;
assert.deepEqual(sent.map((r) => r.run_type), ["chain", "llm", "tool"]);
assert.equal(sent[0].session_name, "ASE3-test");
assert.equal(sent[0].outputs.response, "Listo");
assert.equal(sent[1].extra.metadata.completion_tokens, 3);
assert.equal(sent[2].error, "fallo");

// a failed turn is reported with its error
posts.length = 0;
const bad = startTurnTrace({ message: "x", provider: "local", onboarding: true });
bad.fail(new TypeError("kaput"));
await new Promise((r) => setTimeout(r, 20));
assert.equal(posts[0].body.post[0].error, "TypeError: kaput");

// network failure and a rejected status never throw
setLangsmithFetch(async () => {
  throw new Error("offline");
});
const t1 = startTurnTrace({ message: "x", provider: "local", onboarding: false });
t1.finish("x");
setLangsmithFetch(async () => ({ ok: false, status: 403 }));
const t2 = startTurnTrace({ message: "x", provider: "local", onboarding: false });
t2.finish("x");
await new Promise((r) => setTimeout(r, 20));

// no key -> never enabled, even if the preference is on
process.env.EXPO_PUBLIC_LANGSMITH_API_KEY = "";
assert.equal(isLangsmithEnabled(), false);
setLangsmithPref(false);

console.log("verifyLangsmith: all assertions passed");
process.exit(0);
