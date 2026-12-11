import {
  Directory,
  DownloadTask,
  File,
  FileMode,
  Paths,
  type DownloadPauseState,
  type DownloadProgress,
} from "expo-file-system";

export type ModelId = "lfm3-1.7b" | "qwen3-4b" | "embeddinggemma-300m";

export interface ModelSpec {
  id: ModelId;
  label: string;
  shortLabel: string;
  repo: string;
  filename: string;
  approxSizeLabel: string;
  /** Exact byte size if known; null skips exact-size check. */
  expectedSizeBytes: number | null;
  /** Expected lowercase hex SHA-256 if known; null skips hash check. */
  sha256: string | null;
  recommended: boolean;
}

export const MODEL_CATALOG: readonly ModelSpec[] = [
  {
    id: "lfm3-1.7b",
    label: "LFM3 1.7B (QAD-Q4_0)",
    shortLabel: "LFM3 1.7B",
    repo: "LiquidAI/LFM3-1.7B-GGUF",
    filename: "LFM3-1.7B-QAD-Q4_0.gguf",
    approxSizeLabel: "~1.05 GB",
    expectedSizeBytes: 1049615680,
    sha256: "43a7d09a0e9cba91b63eb7052488b9564569bddfd65754d2e426465e572a7452",
    recommended: true,
  },
  {
    id: "qwen3-4b",
    label: "Qwen3 4B Instruct 2507 (Q4_K_M)",
    shortLabel: "Qwen3 4B",
    repo: "unsloth/Qwen3-4B-Instruct-2507-GGUF",
    filename: "Qwen3-4B-Instruct-2507-Q4_K_M.gguf",
    approxSizeLabel: "~2.50 GB",
    expectedSizeBytes: null,
    sha256: null,
    recommended: false,
  },
] as const;

/** On-device embeddings for RAG (not part of the chat-model catalog). Size from the HF Content-Length. */
export const EMBEDDING_MODEL_SPEC: ModelSpec = {
  id: "embeddinggemma-300m",
  label: "EmbeddingGemma 300M (Q8_0)",
  shortLabel: "EmbeddingGemma 300M",
  repo: "ggml-org/embeddinggemma-300M-GGUF",
  filename: "embeddinggemma-300M-Q8_0.gguf",
  approxSizeLabel: "~334 MB",
  expectedSizeBytes: 333590944,
  sha256: "b5ce9d77a3fc4b3b39ccb5643c36777911cc4eb46a66962eadfa3f5f60490d63",
  recommended: true,
};

export function getModelSpec(id: ModelId): ModelSpec {
  const spec = MODEL_CATALOG.find((m) => m.id === id);
  if (!spec) throw new Error(`Unknown model id: ${id}`);
  return spec;
}

export function resolveHuggingFaceUrl(repo: string, filename: string): string {
  return `https://huggingface.co/${repo}/resolve/main/${filename}`;
}

export function getModelsDirectory(): Directory {
  const dir = new Directory(Paths.document, "llm-models");
  if (!dir.exists) {
    dir.create({ intermediates: true, idempotent: true });
  }
  return dir;
}

export function getModelFile(spec: ModelSpec): File {
  return new File(getModelsDirectory(), spec.filename);
}

function getResumeStateFile(spec: ModelSpec): File {
  return new File(getModelsDirectory(), `${spec.filename}.resume.json`);
}

export interface ModelFileStatus {
  downloaded: boolean;
  hasResumeState: boolean;
  sizeBytes: number;
  uri: string;
}

export function getModelStatus(spec: ModelSpec): ModelFileStatus {
  const file = getModelFile(spec);
  const resumeFile = getResumeStateFile(spec);
  const hasResumeState = resumeFile.exists;
  const exists = file.exists;
  const sizeBytes = exists ? file.size : 0;
  // A file with an active resume sidecar is still incomplete.
  const downloaded = exists && sizeBytes > 0 && !hasResumeState;
  return {
    downloaded,
    hasResumeState,
    sizeBytes,
    uri: file.uri,
  };
}

export function deleteModel(spec: ModelSpec): void {
  const file = getModelFile(spec);
  const resumeFile = getResumeStateFile(spec);
  if (file.exists) file.delete();
  if (resumeFile.exists) resumeFile.delete();
}

export interface ModelDownloadProgress {
  bytesWritten: number;
  totalBytes: number;
  /** 0..1 when totalBytes is known, otherwise 0. */
  progress: number;
}

export interface ModelDownloadHandle {
  /** Resolves to the downloaded file URI, or null if paused. */
  promise: Promise<string | null>;
  pause: () => Promise<void>;
  cancel: () => void;
}

function readResumeState(spec: ModelSpec): DownloadPauseState | null {
  const resumeFile = getResumeStateFile(spec);
  if (!resumeFile.exists) return null;
  try {
    const raw = resumeFile.textSync();
    const parsed = JSON.parse(raw) as Partial<DownloadPauseState>;
    if (typeof parsed.url === "string" && typeof parsed.fileUri === "string") {
      return parsed as DownloadPauseState;
    }
  } catch {
    // Corrupt sidecar: remove and start fresh.
  }
  try {
    resumeFile.delete();
  } catch {
    // Ignore cleanup errors.
  }
  return null;
}

function saveResumeState(spec: ModelSpec, state: DownloadPauseState): void {
  const resumeFile = getResumeStateFile(spec);
  resumeFile.write(JSON.stringify(state));
}

function clearResumeState(spec: ModelSpec): void {
  const resumeFile = getResumeStateFile(spec);
  if (resumeFile.exists) resumeFile.delete();
}

export function startModelDownload(
  spec: ModelSpec,
  onProgress?: (progress: ModelDownloadProgress) => void,
): ModelDownloadHandle {
  const url = resolveHuggingFaceUrl(spec.repo, spec.filename);
  const targetFile = getModelFile(spec);
  const savedState = readResumeState(spec);

  const emitProgress = (data: DownloadProgress) => {
    const progress =
      data.totalBytes > 0 ? Math.min(1, Math.max(0, data.bytesWritten / data.totalBytes)) : 0;
    onProgress?.({
      bytesWritten: data.bytesWritten,
      totalBytes: data.totalBytes,
      progress,
    });
  };

  let task: DownloadTask;
  let isResuming = false;

  if (savedState && savedState.url === url) {
    task = DownloadTask.fromSavable(savedState, { onProgress: emitProgress });
    isResuming = true;
  } else {
    if (targetFile.exists) {
      targetFile.delete();
    }
    clearResumeState(spec);
    task = File.createDownloadTask(url, targetFile, { onProgress: emitProgress });
  }

  let pausedByUser = false;

  const promise = (async (): Promise<string | null> => {
    try {
      const result = isResuming ? await task.resumeAsync() : await task.downloadAsync();
      if (!result) {
        if (pausedByUser && task.state === "paused") {
          saveResumeState(spec, task.savable());
        }
        return null;
      }

      clearResumeState(spec);
      const verification = verifyModelFile(spec);
      if (!verification.ok) {
        deleteModel(spec);
        throw new Error(verification.reason ?? "Model verification failed");
      }
      return result.uri;
    } catch (err) {
      if (pausedByUser) return null;
      throw err;
    } finally {
      if (task.state !== "paused") {
        task.release();
      }
    }
  })();

  return {
    promise,
    pause: async () => {
      if (task.state !== "active") return;
      pausedByUser = true;
      await task.pauseAsync();
      if ((task.state as string) === "paused") {
        saveResumeState(spec, task.savable());
      }
      task.release();
    },
    cancel: () => {
      pausedByUser = false;
      task.cancel();
      clearResumeState(spec);
      if (targetFile.exists) {
        try {
          targetFile.delete();
        } catch {
          // Ignore partial file cleanup errors.
        }
      }
    },
  };
}

export interface ModelVerificationResult {
  ok: boolean;
  sizeBytes: number;
  sha256?: string;
  reason?: string;
}

/**
 * Verifies file existence, optional exact byte size, and optional SHA-256.
 * Uses streaming chunk reads (1 MiB) so large GGUF files never load into RAM.
 */
/** Cheap, synchronous check (exists, non-empty, exact size). The SHA-256 is verified once, right after
 * a download, by verifyModelIntegrityAsync: hashing a ~1 GB file here would freeze the UI. */
export function verifyModelFile(spec: ModelSpec): ModelVerificationResult {
  const file = getModelFile(spec);
  if (!file.exists) {
    return { ok: false, sizeBytes: 0, reason: "Model file does not exist." };
  }
  const sizeBytes = file.size;
  if (sizeBytes <= 0) {
    return { ok: false, sizeBytes: 0, reason: "Model file is empty." };
  }
  if (spec.expectedSizeBytes !== null && sizeBytes !== spec.expectedSizeBytes) {
    return {
      ok: false,
      sizeBytes,
      reason: `Size mismatch: expected ${spec.expectedSizeBytes} bytes, got ${sizeBytes} bytes.`,
    };
  }
  return { ok: true, sizeBytes };
}

// Pure-TS streaming SHA-256 (FIPS 180-4) for chunked verification of multi-GB GGUF files
// without adding dependencies or loading the file into memory.
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

class IncrementalSha256 {
  private h0 = 0x6a09e667;
  private h1 = 0xbb67ae85;
  private h2 = 0x3c6ef372;
  private h3 = 0xa54ff53a;
  private h4 = 0x510e527f;
  private h5 = 0x9b05688c;
  private h6 = 0x1f83d9ab;
  private h7 = 0x5be0cd19;
  private buffer = new Uint8Array(64);
  private bufferLen = 0;
  private totalBytes = 0;
  private w = new Uint32Array(64);

  update(chunk: Uint8Array): void {
    this.totalBytes += chunk.length;
    let offset = 0;
    if (this.bufferLen > 0) {
      const take = Math.min(64 - this.bufferLen, chunk.length);
      this.buffer.set(chunk.subarray(0, take), this.bufferLen);
      this.bufferLen += take;
      offset += take;
      if (this.bufferLen === 64) {
        this.compress(this.buffer, 0);
        this.bufferLen = 0;
      }
    }
    while (offset + 64 <= chunk.length) {
      this.compress(chunk, offset);
      offset += 64;
    }
    if (offset < chunk.length) {
      this.buffer.set(chunk.subarray(offset), 0);
      this.bufferLen = chunk.length - offset;
    }
  }

  digestHex(): string {
    const bitLenHigh = Math.floor(this.totalBytes / 0x20000000);
    const bitLenLow = (this.totalBytes << 3) >>> 0;

    this.buffer[this.bufferLen++] = 0x80;
    if (this.bufferLen > 56) {
      this.buffer.fill(0, this.bufferLen, 64);
      this.compress(this.buffer, 0);
      this.bufferLen = 0;
    }
    this.buffer.fill(0, this.bufferLen, 56);
    const view = new DataView(this.buffer.buffer);
    view.setUint32(56, bitLenHigh, false);
    view.setUint32(60, bitLenLow, false);
    this.compress(this.buffer, 0);

    return [this.h0, this.h1, this.h2, this.h3, this.h4, this.h5, this.h6, this.h7]
      .map((n) => (n >>> 0).toString(16).padStart(8, "0"))
      .join("");
  }

  private compress(block: Uint8Array, offset: number): void {
    const w = this.w;
    for (let i = 0; i < 16; i++) {
      const j = offset + i * 4;
      w[i] =
        ((block[j] << 24) | (block[j + 1] << 16) | (block[j + 2] << 8) | block[j + 3]) >>> 0;
    }
    for (let i = 16; i < 64; i++) {
      const s0 =
        ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^
        ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^
        (w[i - 15] >>> 3);
      const s1 =
        ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^
        ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^
        (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = this.h0;
    let b = this.h1;
    let c = this.h2;
    let d = this.h3;
    let e = this.h4;
    let f = this.h5;
    let g = this.h6;
    let h = this.h7;

    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    this.h0 = (this.h0 + a) >>> 0;
    this.h1 = (this.h1 + b) >>> 0;
    this.h2 = (this.h2 + c) >>> 0;
    this.h3 = (this.h3 + d) >>> 0;
    this.h4 = (this.h4 + e) >>> 0;
    this.h5 = (this.h5 + f) >>> 0;
    this.h6 = (this.h6 + g) >>> 0;
    this.h7 = (this.h7 + h) >>> 0;
  }
}

const HASH_CHUNK_BYTES = 1024 * 1024; // 1 MiB

const YIELD_EVERY_CHUNKS = 8;
const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/** Streams `total` bytes through SHA-256, yielding to the event loop every few chunks so the UI stays alive.
 * `readChunk(n)` returns the next up-to-n bytes (empty when the data ends early). */
export async function sha256HexStreaming(
  readChunk: (maxBytes: number) => Uint8Array,
  total: number,
  onProgress?: (fraction: number) => void,
): Promise<string> {
  const hasher = new IncrementalSha256();
  let read = 0;
  let chunks = 0;
  while (read < total) {
    const chunk = readChunk(Math.min(HASH_CHUNK_BYTES, total - read));
    if (chunk.length === 0) break;
    hasher.update(chunk);
    read += chunk.length;
    chunks += 1;
    if (chunks % YIELD_EVERY_CHUNKS === 0) {
      onProgress?.(Math.min(1, read / total));
      await tick();
    }
  }
  onProgress?.(1);
  return hasher.digestHex();
}

async function computeFileSha256Async(file: File, onProgress?: (fraction: number) => void): Promise<string> {
  const handle = file.open(FileMode.ReadOnly);
  try {
    const total = handle.size ?? file.size;
    return await sha256HexStreaming((n) => handle.readBytes(n), total, onProgress);
  } finally {
    handle.close();
  }
}

/** Full integrity check against the pinned SHA-256 (no-op success when the spec pins none). Call once after
 * a download, never on the startup path. On mismatch the caller must delete the file. */
export async function verifyModelIntegrityAsync(
  spec: ModelSpec,
  onProgress?: (fraction: number) => void,
): Promise<ModelVerificationResult> {
  const quick = verifyModelFile(spec);
  if (!quick.ok || spec.sha256 === null) return quick;
  const actual = await computeFileSha256Async(getModelFile(spec), onProgress);
  if (actual !== spec.sha256.toLowerCase()) {
    return {
      ok: false,
      sizeBytes: quick.sizeBytes,
      sha256: actual,
      reason: `SHA-256 mismatch: expected ${spec.sha256}, got ${actual}.`,
    };
  }
  return { ok: true, sizeBytes: quick.sizeBytes, sha256: actual };
}

export function formatBytes(bytes: number): string {
  if (bytes <= 0) return "0 MB";
  const gb = bytes / (1024 * 1024 * 1024);
  if (gb >= 1) return `${gb.toFixed(2)} GB`;
  const mb = bytes / (1024 * 1024);
  return `${mb.toFixed(1)} MB`;
}
