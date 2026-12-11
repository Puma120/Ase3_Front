// Direct Android OAuth 2.0 with PKCE (no client_secret, no cloud backend).
// Stores refresh_token in SecureStore via localStore; access_token lives in memory only.

import { cfg } from "../config";
import { logEvent } from "../diag/log";
import * as Crypto from "expo-crypto";
import * as WebBrowser from "expo-web-browser";

import { getItem, removeItem, setItem } from "../../services/localStore";
import {
  buildAuthUrl,
  computeCodeChallenge,
  generateCodeVerifier,
  generateState,
  parseRedirect,
  tokenExpired,
} from "./pure";

export const GOOGLE_REDIRECT_URI = "com.ase3.agentetdah:/oauth2redirect";
export const GOOGLE_SCOPES = [
  "https://www.googleapis.com/auth/calendar",
  "https://www.googleapis.com/auth/tasks",
  "https://www.googleapis.com/auth/gmail.readonly",
  "openid",
  "email",
];

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const REVOKE_URL = "https://oauth2.googleapis.com/revoke";
const REFRESH_TOKEN_KEY = "google_oauth_refresh_token";

export class GoogleHttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "GoogleHttpError";
    this.status = status;
  }
}

let cachedAccessToken: string | null = null;
let cachedExpiresAtMs = 0;
let customFetch: typeof fetch | null = null;

/** Overrides fetch for tests; pass null to restore global fetch. */
export function setGoogleFetch(fn: typeof fetch | null): void {
  customFetch = fn;
}

/** Clears in-memory access token cache (used by tests and disconnect). */
export function clearAccessTokenCache(): void {
  cachedAccessToken = null;
  cachedExpiresAtMs = 0;
}

function resolveFetch(override?: typeof fetch): typeof fetch {
  return override ?? customFetch ?? globalThis.fetch;
}

function getClientId(): string {
  return cfg.googleClientId();
}

export function isGoogleConnected(): boolean {
  return Boolean(getItem(REFRESH_TOKEN_KEY));
}

async function readErrorMessage(res: Response): Promise<string> {
  const raw = await res.text().catch(() => "");
  try {
    const parsed = JSON.parse(raw) as {
      error?: string | { message?: string };
      error_description?: string;
    };
    if (typeof parsed.error === "object" && parsed.error?.message) {
      return parsed.error.message;
    }
    if (parsed.error_description) return parsed.error_description;
    if (typeof parsed.error === "string") return parsed.error;
  } catch {
    // plain text body
  }
  return raw.slice(0, 200) || `HTTP ${res.status}`;
}

/** Logged wrapper: connect results land in the diagnostic log (never the tokens). */
export async function connectGoogle(
  fetchOverride?: typeof fetch,
): Promise<{ ok: boolean; error?: string }> {
  const result = await connectGoogleInner(fetchOverride);
  if (result.ok) logEvent("google", "connect ok");
  else logEvent("google", `connect failed: ${result.error ?? "unknown"}`, "warn");
  return result;
}

async function connectGoogleInner(
  fetchOverride?: typeof fetch,
): Promise<{ ok: boolean; error?: string }> {
  const clientId = getClientId();
  if (!clientId) {
    return {
      ok: false,
      error: "Falta configurar el ID de cliente de Google (EXPO_PUBLIC_GOOGLE_ANDROID_CLIENT_ID).",
    };
  }

  try {
    const verifier = generateCodeVerifier(Crypto.getRandomBytes(48));
    const state = generateState(Crypto.getRandomBytes(16));
    const challenge = await computeCodeChallenge(verifier, (input) =>
      Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, input, {
        encoding: Crypto.CryptoEncoding.BASE64,
      }),
    );

    const authUrl = buildAuthUrl(clientId, GOOGLE_REDIRECT_URI, challenge, state, GOOGLE_SCOPES);
    const session = await WebBrowser.openAuthSessionAsync(authUrl, GOOGLE_REDIRECT_URI);

    if (session.type !== "success" || !("url" in session) || !session.url) {
      return {
        ok: false,
        error:
          session.type === "cancel" || session.type === "dismiss"
            ? "Inicio de sesion con Google cancelado."
            : "No se completo el inicio de sesion con Google.",
      };
    }

    const parsed = parseRedirect(session.url, state);
    if ("error" in parsed) {
      return { ok: false, error: parsed.error };
    }

    const body = new URLSearchParams({
      client_id: clientId,
      code: parsed.code,
      code_verifier: verifier,
      redirect_uri: GOOGLE_REDIRECT_URI,
      grant_type: "authorization_code",
    });

    const res = await resolveFetch(fetchOverride)(TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: body.toString(),
    });

    if (!res.ok) {
      const msg = await readErrorMessage(res);
      return { ok: false, error: `Google rechazo el intercambio de token: ${msg}` };
    }

    const data = (await res.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
    };

    if (!data.access_token) {
      return { ok: false, error: "Google no devolvio un access token valido." };
    }

    const refreshToken = data.refresh_token || getItem(REFRESH_TOKEN_KEY);
    if (!refreshToken) {
      return { ok: false, error: "Google no devolvio refresh token. Intenta conectar de nuevo." };
    }

    setItem(REFRESH_TOKEN_KEY, refreshToken);
    cachedAccessToken = data.access_token;
    cachedExpiresAtMs = Date.now() + (Number(data.expires_in) || 3600) * 1000;
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "No se pudo conectar con Google.",
    };
  }
}

export async function disconnectGoogle(fetchOverride?: typeof fetch): Promise<void> {
  const tokenToRevoke = getItem(REFRESH_TOKEN_KEY) ?? cachedAccessToken;
  removeItem(REFRESH_TOKEN_KEY);
  clearAccessTokenCache();
  if (!tokenToRevoke) return;
  try {
    await resolveFetch(fetchOverride)(REVOKE_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token: tokenToRevoke }).toString(),
    });
  } catch {
    // best-effort revocation
  }
}

export async function getAccessToken(
  forceRefresh = false,
  fetchOverride?: typeof fetch,
): Promise<string> {
  if (!forceRefresh && cachedAccessToken && !tokenExpired(cachedExpiresAtMs)) {
    return cachedAccessToken;
  }

  const refreshToken = getItem(REFRESH_TOKEN_KEY);
  if (!refreshToken) {
    clearAccessTokenCache();
    throw new GoogleHttpError(401, "No hay cuenta de Google conectada.");
  }

  const clientId = getClientId();
  if (!clientId) {
    throw new Error("Falta configurar EXPO_PUBLIC_GOOGLE_ANDROID_CLIENT_ID.");
  }

  const body = new URLSearchParams({
    client_id: clientId,
    refresh_token: refreshToken,
    grant_type: "refresh_token",
  });

  const res = await resolveFetch(fetchOverride)(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: body.toString(),
  });

  const raw = await res.text().catch(() => "");
  let parsed: {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    error?: string;
    error_description?: string;
  } = {};
  try {
    parsed = JSON.parse(raw);
  } catch {
    // non-json response
  }

  if (!res.ok) {
    if (parsed.error === "invalid_grant") {
      removeItem(REFRESH_TOKEN_KEY);
      clearAccessTokenCache();
      throw new GoogleHttpError(
        res.status,
        "La sesion de Google expiro. Vuelve a conectar tu cuenta en Ajustes.",
      );
    }
    const msg = parsed.error_description || parsed.error || raw.slice(0, 200) || `HTTP ${res.status}`;
    throw new GoogleHttpError(res.status, `Error al refrescar token de Google: ${msg}`);
  }

  if (!parsed.access_token) {
    throw new GoogleHttpError(500, "Google no devolvio access_token al refrescar.");
  }

  if (parsed.refresh_token) {
    setItem(REFRESH_TOKEN_KEY, parsed.refresh_token);
  }
  cachedAccessToken = parsed.access_token;
  cachedExpiresAtMs = Date.now() + (Number(parsed.expires_in) || 3600) * 1000;
  return cachedAccessToken;
}

export async function googleFetch(
  url: string,
  init: RequestInit = {},
  fetchOverride?: typeof fetch,
): Promise<Response> {
  const fetcher = resolveFetch(fetchOverride);

  const attempt = async (forceRefresh: boolean): Promise<Response> => {
    const token = await getAccessToken(forceRefresh, fetchOverride);
    const headers = new Headers(init.headers);
    headers.set("Authorization", `Bearer ${token}`);
    return fetcher(url, { ...init, headers });
  };

  let res = await attempt(false);
  if (res.status === 401) {
    res = await attempt(true);
  }

  if (!res.ok) {
    const msg = await readErrorMessage(res);
    throw new GoogleHttpError(res.status, `Google API (${res.status}): ${msg}`);
  }

  return res;
}
