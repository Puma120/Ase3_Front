// Gmail v1 REST client (read-only metadata + snippet).

import { googleFetch } from "./auth";
import { type GoogleGmailMessage, type ParsedEmail, parseGmailMessage } from "./pure";

const GMAIL_BASE = "https://gmail.googleapis.com/gmail/v1/users/me/messages";

export async function readRecentEmails(
  maxResults = 10,
  fetchOverride?: typeof fetch,
): Promise<{ emails: ParsedEmail[] }> {
  const limit = Math.max(1, Math.min(10, Math.round(Number(maxResults) || 10)));
  const listParams = new URLSearchParams({
    q: "in:inbox",
    maxResults: String(limit),
  });

  const listRes = await googleFetch(`${GMAIL_BASE}?${listParams.toString()}`, {}, fetchOverride);
  const listData = (await listRes.json()) as { messages?: { id: string }[] };
  const refs = Array.isArray(listData.messages) ? listData.messages.slice(0, limit) : [];
  if (!refs.length) return { emails: [] };

  const details = await Promise.all(
    refs.map(async ({ id }) => {
      const url =
        `${GMAIL_BASE}/${encodeURIComponent(id)}` +
        "?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date";
      const res = await googleFetch(url, {}, fetchOverride);
      const msg = (await res.json()) as GoogleGmailMessage;
      return parseGmailMessage(msg);
    }),
  );

  return { emails: details };
}
