// Run via `npm run test:local` (needs the loader: node --import ./src/local/tools/test/register.mjs).
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";

import { EMBEDDING_MODEL_SPEC, MODEL_CATALOG, sha256HexStreaming } from "./modelManager.ts";

const sha = (buf) => createHash("sha256").update(buf).digest("hex");
const reader = (buf) => {
  let pos = 0;
  return (n) => {
    const out = buf.subarray(pos, Math.min(pos + n, buf.length));
    pos += out.length;
    return new Uint8Array(out);
  };
};

// matches node:crypto on empty, tiny, block-boundary and multi-chunk inputs (chunk = 1 MiB)
for (const size of [0, 1, 55, 56, 63, 64, 65, 1024 * 1024 - 1, 1024 * 1024, 1024 * 1024 + 1, 9 * 1024 * 1024 + 123]) {
  const data = randomBytes(size);
  assert.equal(await sha256HexStreaming(reader(data), size), sha(data), `size ${size}`);
}

// known vector
assert.equal(
  await sha256HexStreaming(reader(Buffer.from("abc")), 3),
  "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
);

// yields to the event loop while hashing (a timer must be able to fire mid-hash) and reports progress
const big = randomBytes(24 * 1024 * 1024);
let timerFired = false;
setTimeout(() => (timerFired = true), 0);
const progress = [];
const got = await sha256HexStreaming(reader(big), big.length, (f) => progress.push(f));
assert.equal(got, sha(big));
assert.ok(timerFired, "the hash must yield so the UI thread stays responsive");
assert.ok(progress.length >= 2 && progress.at(-1) === 1 && progress.every((f, i) => i === 0 || f >= progress[i - 1]));

// a truncated download hashes differently from the pinned value (what the integrity check catches)
const full = randomBytes(3 * 1024 * 1024);
assert.notEqual(await sha256HexStreaming(reader(full.subarray(0, full.length - 1)), full.length), sha(full));

// both models used by the app are pinned with a well-formed SHA-256 and exact size
const lfm = MODEL_CATALOG.find((m) => m.id === "lfm3-1.7b");
for (const spec of [lfm, EMBEDDING_MODEL_SPEC]) {
  assert.match(spec.sha256 ?? "", /^[0-9a-f]{64}$/, spec.id);
  assert.ok(spec.expectedSizeBytes > 1_000_000, spec.id);
}

console.log("verifyHash: all assertions passed");
process.exit(0);
