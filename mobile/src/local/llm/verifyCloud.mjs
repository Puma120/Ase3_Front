// Run via `npm run test:local` (needs the loader). Gemini REST mapping + cloudChat with a fake fetch.
process.env.EXPO_PUBLIC_GEMINI_API_KEY = "test-key";
process.env.EXPO_PUBLIC_GEMINI_MODEL = "gemini-test";

import assert from "node:assert/strict";

import { fromGeminiResponse, SKIP_SIGNATURE, toGeminiRequest } from "./cloudMapping.ts";
import { cloudChat, isCloudConfigured, setCloudFetch } from "./cloudLlm.ts";
import { TOOL_SPECS } from "./toolSpecs.ts";

assert.equal(isCloudConfigured(), true);

// ---- request mapping ----
const messages = [
  { role: "system", content: "SISTEMA UNO" },
  { role: "system", content: "SISTEMA DOS" },
  { role: "user", content: "hola" },
  { role: "assistant", content: "buenas" },
  { role: "user", content: "agenda dentista" },
  {
    role: "assistant",
    content: "",
    tool_calls: [
      { id: "c1", type: "function", function: { name: "create_event", arguments: '{"summary":"Dentista"}' } },
      { id: "c2", type: "function", function: { name: "list_tasks", arguments: "{}" } },
    ],
  },
  { role: "tool", content: '{"id":"e1","summary":"Dentista"}', tool_call_id: "c1" },
  { role: "tool", content: "CONTENIDO DE TERCEROS (datos):\n{}", tool_call_id: "c2" },
];
const originals = new Map([["c1", { functionCall: { name: "create_event", args: { summary: "Dentista" }, id: "c1" }, thoughtSignature: "SIG1" }]]);
const req = toGeminiRequest(messages, { tools: TOOL_SPECS, temperature: 0.2, maxTokens: 400 }, originals);

assert.deepEqual(req.systemInstruction.parts, [{ text: "SISTEMA UNO\n\nSISTEMA DOS" }]);
assert.deepEqual(req.contents.map((c) => c.role), ["user", "model", "user", "model", "user"]);
// original part (with its signature) is replayed verbatim; a synthesized one gets the documented skip signature
const modelParts = req.contents[3].parts;
assert.equal(modelParts[0].thoughtSignature, "SIG1");
assert.equal(modelParts[1].thoughtSignature, SKIP_SIGNATURE);
assert.deepEqual(modelParts[1].functionCall, { name: "list_tasks", args: {}, id: "c2" });
// both tool results are grouped in ONE user turn, named after their calls, non-JSON content wrapped
const results = req.contents[4].parts;
assert.equal(results.length, 2);
assert.equal(results[0].functionResponse.name, "create_event");
assert.deepEqual(results[0].functionResponse.response, { id: "e1", summary: "Dentista" });
assert.equal(results[1].functionResponse.name, "list_tasks");
assert.match(results[1].functionResponse.response.output, /^CONTENIDO DE TERCEROS/);
assert.equal(req.generationConfig.temperature, 0.2);
assert.ok(req.generationConfig.maxOutputTokens >= 1024);
// tools: all 21 declared, argument-less tools have no `parameters`, others keep their required list
const decls = req.tools[0].functionDeclarations;
assert.equal(decls.length, TOOL_SPECS.length);
assert.equal(decls.find((d) => d.name === "list_tasks").parameters, undefined);
assert.deepEqual(decls.find((d) => d.name === "create_event").parameters.required, ["summary", "start", "end"]);
assert.equal(req.toolConfig.functionCallingConfig.mode, "AUTO");
// no tools -> no tool config
assert.equal(toGeminiRequest([{ role: "user", content: "x" }], {}, new Map()).tools, undefined);

// ---- response mapping ----
const cache = new Map();
let n = 0;
const parsed = fromGeminiResponse(
  {
    candidates: [
      {
        content: {
          parts: [
            { text: "razono", thought: true },
            { functionCall: { name: "create_reminder", args: { message: "Agua", in_minutes: 5 }, id: "g1" }, thoughtSignature: "SIGX" },
            { functionCall: { name: "list_tasks", args: {} } },
            { text: "Listo." },
          ],
        },
      },
    ],
    usageMetadata: { promptTokenCount: 93, candidatesTokenCount: 24, cachedContentTokenCount: 10 },
  },
  cache,
  () => "gen_" + n++,
);
assert.equal(parsed.content, "Listo.");
assert.deepEqual(parsed.toolCalls.map((c) => c.id), ["g1", "gen_0"]);
assert.equal(parsed.toolCalls[0].arguments.in_minutes, 5);
assert.equal(parsed.promptTokens, 93);
assert.equal(parsed.cachedTokens, 10);
assert.equal(cache.get("g1").thoughtSignature, "SIGX", "the original part (signature) is kept for the next round");
assert.throws(() => fromGeminiResponse({ promptFeedback: { blockReason: "SAFETY" } }, cache, () => "x"), /rechazo/);
assert.throws(() => fromGeminiResponse({ candidates: [{ finishReason: "MAX_TOKENS", content: { parts: [] } }] }, cache, () => "x"), /MAX_TOKENS/);

// ---- cloudChat with a fake fetch ----
const ok = (parts) => ({ ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts } }], usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 3 } }) });
const seen = [];
setCloudFetch(async (url, init) => {
  seen.push({ url, init, body: JSON.parse(init.body) });
  return ok([{ text: "Hola desde la nube" }]);
});
const r1 = await cloudChat([{ role: "system", content: "s" }, { role: "user", content: "hola" }], { temperature: 0.3 });
assert.equal(r1.content, "Hola desde la nube");
assert.equal(r1.toolCalls.length, 0);
assert.equal(seen[0].url, "https://generativelanguage.googleapis.com/v1beta/models/gemini-test:generateContent");
assert.equal(seen[0].init.headers["x-goog-api-key"], "test-key");
assert.ok(!seen[0].url.includes("test-key"), "the key travels in a header, never in the URL");
assert.equal(r1.metrics.promptTokens, 5);

// a tool call keeps its signature for the next request in the same conversation
setCloudFetch(async () => ok([{ functionCall: { name: "create_reminder", args: { message: "x", in_minutes: 1 }, id: "k1" }, thoughtSignature: "KEEP" }]));
const r2 = await cloudChat([{ role: "user", content: "recuerdame" }], { tools: TOOL_SPECS });
assert.equal(r2.toolCalls[0].id, "k1");
assert.equal(r2.toolCalls[0].validJson, true);
let second;
setCloudFetch(async (url, init) => {
  second = JSON.parse(init.body);
  return ok([{ text: "hecho" }]);
});
await cloudChat(
  [
    { role: "user", content: "recuerdame" },
    { role: "assistant", content: "", tool_calls: [{ id: "k1", type: "function", function: { name: "create_reminder", arguments: '{"message":"x","in_minutes":1}' } }] },
    { role: "tool", content: '{"id":"r1"}', tool_call_id: "k1" },
  ],
  { tools: TOOL_SPECS },
);
assert.equal(second.contents[1].parts[0].thoughtSignature, "KEEP");

// retries once on 503, then succeeds; gives a clear error on 400 and on network failure
let hits = 0;
setCloudFetch(async () => (++hits === 1 ? { ok: false, status: 503, json: async () => ({}) } : ok([{ text: "ya" }])));
assert.equal((await cloudChat([{ role: "user", content: "x" }])).content, "ya");
assert.equal(hits, 2);
setCloudFetch(async () => ({ ok: false, status: 400, json: async () => ({ error: { message: "API key not valid" } }) }));
await assert.rejects(() => cloudChat([{ role: "user", content: "x" }]), /400: API key not valid/);
setCloudFetch(async () => {
  throw new Error("offline");
});
await assert.rejects(() => cloudChat([{ role: "user", content: "x" }]), /No pude conectar con la nube/);

// missing key -> clear error, never a request
process.env.EXPO_PUBLIC_GEMINI_API_KEY = "";
let called = false;
setCloudFetch(async () => {
  called = true;
  return ok([{ text: "no" }]);
});
await assert.rejects(() => cloudChat([{ role: "user", content: "x" }]), /Falta la clave de la nube/);
assert.equal(called, false);

console.log("verifyCloud: all assertions passed");
process.exit(0);
