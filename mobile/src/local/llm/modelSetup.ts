// Download state of the on-device models (chat + embeddings) shared with the UI.

import { logError, logEvent } from "../diag/log";
import { Paths } from "expo-file-system";

import {
  EMBEDDING_MODEL_SPEC,
  getModelSpec,
  getModelStatus,
  startModelDownload,
  deleteModel,
  verifyModelFile,
  verifyModelIntegrityAsync,
  type ModelDownloadHandle,
  type ModelSpec,
} from "./modelManager";

export const CHAT_MODEL_SPEC: ModelSpec = getModelSpec("lfm3-1.7b");

export type SetupPhase = "ready" | "missing" | "downloading" | "paused" | "error";

export interface SetupState {
  phase: SetupPhase;
  /** Label of the file being downloaded. */
  current: string;
  /** 0..1 over the whole set of missing files. */
  progress: number;
  error: string | null;
}

type Listener = (state: SetupState) => void;

const listeners = new Set<Listener>();
let handle: ModelDownloadHandle | null = null;
let state: SetupState = { phase: "missing", current: "", progress: 0, error: null };

function set(next: Partial<SetupState>): void {
  state = { ...state, ...next };
  listeners.forEach((l) => l(state));
}

function isReady(spec: ModelSpec): boolean {
  try {
    return getModelStatus(spec).downloaded && verifyModelFile(spec).ok;
  } catch {
    return false;
  }
}

export const isChatModelReady = (): boolean => isReady(CHAT_MODEL_SPEC);
export const isEmbeddingReady = (): boolean => isReady(EMBEDDING_MODEL_SPEC);

export function getSetupState(): SetupState {
  if (state.phase === "downloading" || state.phase === "paused" || state.phase === "error") return state;
  return { ...state, phase: isChatModelReady() && isEmbeddingReady() ? "ready" : "missing" };
}

export function subscribeSetup(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Downloads whatever is missing (chat model first). Resumable: call again after a pause or error. */
export async function startSetup(): Promise<void> {
  if (state.phase === "downloading") return;
  const pending = [CHAT_MODEL_SPEC, EMBEDDING_MODEL_SPEC].filter((s) => !isReady(s));
  if (!pending.length) {
    set({ phase: "ready", progress: 1, error: null });
    return;
  }
  const needed = pending.reduce((n, s) => n + (s.expectedSizeBytes ?? 0), 0);
  try {
    const free = Paths.availableDiskSpace;
    if (needed > 0 && free > 0 && free < needed * 1.1) {
      const gb = (v: number) => (v / 1_073_741_824).toFixed(1);
      set({
        phase: "error",
        error: `No hay espacio suficiente: necesitas ${gb(needed * 1.1)} GB libres y tienes ${gb(free)} GB.`,
      });
      return;
    }
  } catch {
    // free-space query unavailable: try the download anyway
  }
  const total = pending.reduce((n, s) => n + (s.expectedSizeBytes ?? 0), 0) || pending.length;
  let doneBytes = 0;
  set({ phase: "downloading", current: pending[0].shortLabel, progress: 0, error: null });
  try {
    for (const spec of pending) {
      set({ current: spec.shortLabel });
      handle = startModelDownload(spec, (p) => {
        const part = spec.expectedSizeBytes ?? 1;
        const frac = p.totalBytes > 0 ? p.bytesWritten / p.totalBytes : p.progress;
        set({ progress: Math.min(1, (doneBytes + frac * part) / total) });
      });
      const uri = await handle.promise;
      handle = null;
      if (!uri) {
        set({ phase: "paused" });
        return;
      }
      set({ current: `Verificando ${spec.shortLabel}` });
      const t0 = Date.now();
      const check = await verifyModelIntegrityAsync(spec);
      if (!check.ok) {
        // Corrupted or tampered download: never keep it, never load it.
        deleteModel(spec);
        logEvent("models", `integrity check FAILED for ${spec.id}: ${check.reason ?? "unknown"}`, "error");
        throw new Error(`La descarga de ${spec.shortLabel} esta danada o no coincide con el archivo oficial. Se borro; intenta de nuevo.`);
      }
      logEvent("models", `integrity ok ${spec.id} ms=${Date.now() - t0}`);
      doneBytes += spec.expectedSizeBytes ?? 1;
    }
    set({ phase: "ready", progress: 1, current: "" });
  } catch (e) {
    handle = null;
    logError("models", "download failed", e);
    set({ phase: "error", error: e instanceof Error ? e.message : "No se pudo descargar el modelo." });
  }
}

export async function pauseSetup(): Promise<void> {
  if (handle) await handle.pause();
}
