// Run: node src/local/google/test/verifyGoogle.mjs
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { register } from "node:module";

register("../../tools/test/hooks.mjs", import.meta.url);

// Ensure missing env vars do not throw on import
delete process.env.EXPO_PUBLIC_GOOGLE_ANDROID_CLIENT_ID;
delete process.env.EXPO_PUBLIC_GOOGLE_MAPS_API_KEY;

const pure = await import("../pure.ts");
const auth = await import("../auth.ts");
const calendar = await import("../calendar.ts");
const gmail = await import("../gmail.ts");
const maps = await import("../maps.ts");
const googleIndex = await import("../index.ts");
const { eventsRepo } = await import("../../db/index.ts");
const { runTool } = await import("../../tools/executor.ts");
const secureStore = await import("expo-secure-store");
const webBrowser = await import("expo-web-browser");

const jsonRes = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

// --- 1. Missing clientId / API key does not throw on import, errors clearly on call ---
{
  const res = await auth.connectGoogle();
  assert.equal(res.ok, false);
  assert.match(res.error, /EXPO_PUBLIC_GOOGLE_ANDROID_CLIENT_ID|cliente/i);

  await assert.rejects(() => maps.getTravelTime("A", "B"), /Google Maps/i);
  assert.equal(await maps.getTravelSeconds("A", "B"), null);
}

// --- 2. PKCE S256 compared against node:crypto ---
{
  const seed = randomBytes(48);
  const verifier = pure.generateCodeVerifier(seed);
  assert.equal(verifier.length, 64);
  assert.match(verifier, /^[A-Za-z0-9_-]{64}$/);

  const challenge = await pure.computeCodeChallenge(verifier, (s) =>
    createHash("sha256").update(s).digest("base64"),
  );
  const expected = createHash("sha256").update(verifier).digest("base64url");
  assert.equal(challenge, expected);
}

// --- 3. buildAuthUrl & parseRedirect ---
{
  const url = pure.buildAuthUrl(
    "client-123",
    "com.ase3.agentetdah:/oauth2redirect",
    "chal_abc",
    "st_xyz",
    ["scope.a", "scope.b"],
  );
  const u = new URL(url);
  assert.equal(u.origin + u.pathname, "https://accounts.google.com/o/oauth2/v2/auth");
  assert.equal(u.searchParams.get("client_id"), "client-123");
  assert.equal(u.searchParams.get("redirect_uri"), "com.ase3.agentetdah:/oauth2redirect");
  assert.equal(u.searchParams.get("response_type"), "code");
  assert.equal(u.searchParams.get("access_type"), "offline");
  assert.equal(u.searchParams.get("prompt"), "consent");
  assert.equal(u.searchParams.get("code_challenge"), "chal_abc");
  assert.equal(u.searchParams.get("code_challenge_method"), "S256");
  assert.equal(u.searchParams.get("state"), "st_xyz");
  assert.equal(u.searchParams.get("scope"), "scope.a scope.b");

  assert.deepEqual(
    pure.parseRedirect("com.ase3.agentetdah:/oauth2redirect?code=ok_code&state=st_xyz", "st_xyz"),
    { code: "ok_code" },
  );
  const badState = pure.parseRedirect(
    "com.ase3.agentetdah:/oauth2redirect?code=ok_code&state=wrong",
    "st_xyz",
  );
  assert.ok("error" in badState);
  assert.match(badState.error, /state/i);

  const denied = pure.parseRedirect(
    "com.ase3.agentetdah:/oauth2redirect?error=access_denied&state=st_xyz",
    "st_xyz",
  );
  assert.ok("error" in denied);
  assert.match(denied.error, /access_denied/);
}

// --- 4. tokenExpired ---
{
  const now = 1_000_000;
  assert.equal(pure.tokenExpired(now + 120_000, now), false);
  assert.equal(pure.tokenExpired(now + 30_000, now), true); // within 60s skew
  assert.equal(pure.tokenExpired(now - 1, now), true);
  assert.equal(pure.tokenExpired(0, now), true);
}

// --- 5. RRULE round-trip & Google Event <-> LocalEvent ---
{
  const rule = pure.toRRule({ weekdays: ["mo", "TU", "MO"], until: "2026-12-31" });
  assert.equal(rule, "RRULE:FREQ=WEEKLY;BYDAY=MO,TU;UNTIL=20261231");

  const parsed = pure.fromRRule([rule], "America/Mexico_City");
  assert.deepEqual(parsed, {
    weekdays: ["MO", "TU"],
    until: "2026-12-31",
    timezone: "America/Mexico_City",
  });

  const parsedUtc = pure.fromRRule(["RRULE:FREQ=WEEKLY;BYDAY=WE,FR;UNTIL=20261216T055959Z"]);
  assert.deepEqual(parsedUtc, { weekdays: ["WE", "FR"], until: "2026-12-16" });

  assert.equal(pure.googleEventToLocalInput({ id: "x", status: "cancelled" }), null);

  const allDay = pure.googleEventToLocalInput({
    id: "g_allday",
    summary: "Feriado",
    start: { date: "2026-12-25" },
    end: { date: "2026-12-26" },
  });
  assert.equal(allDay.all_day, true);
  assert.equal(allDay.google_event_id, "g_allday");
  assert.equal(allDay.start_at, "2026-12-25T00:00:00.000Z");

  const timedBody = pure.localEventToGoogleBody(
    {
      id: "loc_1",
      google_event_id: null,
      summary: "Clases",
      description: "Lab",
      location: "Edificio A",
      start_at: "2026-12-07T14:00:00.000Z",
      end_at: "2026-12-07T15:00:00.000Z",
      all_day: false,
      recurrence: { weekdays: ["MO", "WE"], until: "2026-12-20", timezone: "America/Mexico_City" },
      created_at: "",
      updated_at: "",
    },
    "America/Mexico_City",
  );
  assert.deepEqual(timedBody.recurrence, ["RRULE:FREQ=WEEKLY;BYDAY=MO,WE;UNTIL=20261220T235959Z"]);
  assert.equal(timedBody.start.timeZone, "America/Mexico_City");
}

// --- 6. Gmail parsing ---
{
  const parsed = pure.parseGmailMessage({
    id: "m1",
    snippet: "Recordatorio de entrega manana",
    payload: {
      headers: [
        { name: "from", value: "profe@uni.edu" },
        { name: "Subject", value: "Tarea 4" },
        { name: "DATE", value: "Mon, 07 Dec 2026 10:00:00 -0600" },
      ],
    },
  });
  assert.deepEqual(parsed, {
    from: "profe@uni.edu",
    subject: "Tarea 4",
    date: "Mon, 07 Dec 2026 10:00:00 -0600",
    snippet: "Recordatorio de entrega manana",
  });
}

// --- 7. openAtRequestedTime & parseRoutesDuration ---
{
  const office = [1, 2, 3, 4, 5].map((day) => ({
    open: { day, hour: 8, minute: 0 },
    close: { day, hour: 14, minute: 30 },
  }));
  // Tuesday 2026-10-20 10:00 local
  assert.equal(pure.openAtRequestedTime(office, new Date(2026, 9, 20, 10, 0)), true);
  assert.equal(pure.openAtRequestedTime(office, new Date(2026, 9, 20, 16, 0)), false);
  assert.equal(pure.openAtRequestedTime(office, new Date(2026, 9, 25, 10, 0)), false); // Sunday

  // Overnight bar: Friday 20:00 -> Saturday 02:00
  const bar = [{ open: { day: 5, hour: 20, minute: 0 }, close: { day: 6, hour: 2, minute: 0 } }];
  assert.equal(pure.openAtRequestedTime(bar, new Date(2026, 9, 24, 1, 0)), true);
  assert.equal(pure.openAtRequestedTime(bar, new Date(2026, 9, 24, 3, 0)), false);

  // 24h & empty
  assert.equal(
    pure.openAtRequestedTime([{ open: { day: 0, hour: 0, minute: 0 } }], new Date(2026, 9, 20, 3, 0)),
    true,
  );
  assert.equal(pure.openAtRequestedTime([], new Date(2026, 9, 20, 3, 0)), null);

  // With utcOffsetMinutes (-360 = Mexico City): 20:00 UTC = 14:00 local (open), 21:00 UTC = 15:00 local (closed)
  assert.equal(pure.openAtRequestedTime(office, new Date("2026-10-20T20:00:00Z"), -360), true);
  assert.equal(pure.openAtRequestedTime(office, new Date("2026-10-20T21:00:00Z"), -360), false);

  assert.equal(pure.parseRoutesDuration("1234s"), 1234);
  assert.equal(pure.parseRoutesDuration("90.4s"), 90);
  assert.equal(pure.parseRoutesDuration("bad"), null);
}

// --- 8. Auth flow, 401 retry + refresh, invalid_grant clears refresh token ---
{
  process.env.EXPO_PUBLIC_GOOGLE_ANDROID_CLIENT_ID = "android-client-id";
  secureStore.__clearStore();
  auth.clearAccessTokenCache();
  assert.equal(auth.isGoogleConnected(), false);

  webBrowser.__setAuthSessionHandler(async (url) => {
    const state = new URL(url).searchParams.get("state");
    return {
      type: "success",
      url: `com.ase3.agentetdah:/oauth2redirect?code=auth_code_1&state=${state}`,
    };
  });

  let tokenReqBody = "";
  const connectRes = await auth.connectGoogle(async (url, init) => {
    assert.equal(url, "https://oauth2.googleapis.com/token");
    tokenReqBody = String(init.body);
    return jsonRes({ access_token: "tok_1", refresh_token: "ref_1", expires_in: 3600 });
  });
  assert.equal(connectRes.ok, true);
  assert.equal(auth.isGoogleConnected(), true);
  assert.ok(tokenReqBody.includes("grant_type=authorization_code"));
  assert.ok(tokenReqBody.includes("code_verifier="));
  assert.ok(!tokenReqBody.includes("client_secret"));

  // 401 triggers refresh + single retry
  let apiCalls = 0;
  let refreshCalls = 0;
  const retryFetch = async (url, init) => {
    if (url === "https://oauth2.googleapis.com/token") {
      refreshCalls += 1;
      return jsonRes({ access_token: "tok_2", expires_in: 3600 });
    }
    apiCalls += 1;
    const authHeader = new Headers(init.headers).get("Authorization");
    if (apiCalls === 1) {
      assert.equal(authHeader, "Bearer tok_1");
      return jsonRes({ error: { message: "expired" } }, 401);
    }
    assert.equal(authHeader, "Bearer tok_2");
    return jsonRes({ ok: true });
  };
  const r = await auth.googleFetch("https://example.googleapis.com/test", {}, retryFetch);
  assert.equal((await r.json()).ok, true);
  assert.equal(apiCalls, 2);
  assert.equal(refreshCalls, 1);

  // invalid_grant deletes refresh token
  auth.clearAccessTokenCache();
  await assert.rejects(
    () =>
      auth.getAccessToken(true, async () =>
        jsonRes({ error: "invalid_grant", error_description: "Token revoked" }, 400),
      ),
    /expiro|conectar/i,
  );
  assert.equal(auth.isGoogleConnected(), false);
}

// --- 9. Calendar sync: no duplicates, deletes removed Google events, preserves local-only events ---
{
  secureStore.__clearStore();
  auth.clearAccessTokenCache();
  secureStore.setItem("google_oauth_refresh_token", "ref_sync");

  const now = new Date("2026-12-02T12:00:00.000Z");
  await eventsRepo.upsertEvent({
    summary: "Solo Local",
    start_at: "2026-12-03T10:00:00.000Z",
    end_at: "2026-12-03T11:00:00.000Z",
  });

  let remoteItems = [
    {
      id: "g_1",
      summary: "Reunion",
      start: { dateTime: "2026-12-03T15:00:00.000Z" },
      end: { dateTime: "2026-12-03T16:00:00.000Z" },
    },
    {
      id: "g_2",
      summary: "Doctor",
      start: { dateTime: "2026-12-04T15:00:00.000Z" },
      end: { dateTime: "2026-12-04T16:00:00.000Z" },
    },
    {
      id: "g_cancelled",
      status: "cancelled",
      summary: "Cancelado",
      start: { dateTime: "2026-12-04T18:00:00.000Z" },
      end: { dateTime: "2026-12-04T19:00:00.000Z" },
    },
  ];

  const syncFetch = async (url) => {
    if (url === "https://oauth2.googleapis.com/token") {
      return jsonRes({ access_token: "tok_sync", expires_in: 3600 });
    }
    assert.ok(url.includes("singleEvents=false"));
    return jsonRes({ items: remoteItems });
  };

  const s1 = await calendar.syncCalendarFromGoogle(now, syncFetch);
  assert.equal(s1.error, undefined);
  assert.equal(s1.pulled, 2);
  assert.equal(s1.deleted, 0);

  // Sync again with updated title -> should update in place, not duplicate
  remoteItems[0] = { ...remoteItems[0], summary: "Reunion Actualizada" };
  const s2 = await calendar.syncCalendarFromGoogle(now, syncFetch);
  assert.equal(s2.pulled, 2);
  assert.equal(s2.deleted, 0);
  let inWin = await eventsRepo.listEventsInWindow("2026-12-01T00:00:00.000Z", "2026-12-10T00:00:00.000Z");
  assert.equal(inWin.length, 3); // Solo Local + g_1 + g_2
  assert.equal(inWin.find((e) => e.google_event_id === "g_1").summary, "Reunion Actualizada");

  // Remove g_2 from Google -> deleted locally, Solo Local untouched
  remoteItems = [remoteItems[0]];
  const s3 = await calendar.syncCalendarFromGoogle(now, syncFetch);
  assert.equal(s3.deleted, 1);
  inWin = await eventsRepo.listEventsInWindow("2026-12-01T00:00:00.000Z", "2026-12-10T00:00:00.000Z");
  assert.equal(inWin.length, 2);
  assert.ok(inWin.some((e) => e.summary === "Solo Local" && e.google_event_id === null));
  assert.ok(!inWin.some((e) => e.google_event_id === "g_2"));
}

// --- 10. Gmail & Maps clients with fake fetch ---
{
  const gmailFetch = async (url) => {
    if (url === "https://oauth2.googleapis.com/token") {
      return jsonRes({ access_token: "tok_g", expires_in: 3600 });
    }
    if (url.includes("q=in%3Ainbox")) {
      return jsonRes({ messages: [{ id: "m1" }] });
    }
    assert.ok(url.includes("/m1?format=metadata"));
    return jsonRes({
      id: "m1",
      snippet: "Hola mundo",
      payload: {
        headers: [
          { name: "From", value: "ana@test.com" },
          { name: "Subject", value: "Agenda" },
          { name: "Date", value: "Tue, 02 Dec 2026 09:00:00 -0600" },
        ],
      },
    });
  };
  const mailRes = await gmail.readRecentEmails(5, gmailFetch);
  assert.equal(mailRes.emails.length, 1);
  assert.equal(mailRes.emails[0].subject, "Agenda");

  process.env.EXPO_PUBLIC_GOOGLE_MAPS_API_KEY = "maps-key-test";
  const travel = await maps.getTravelTime(
    "19.43,-99.13",
    "Av. Reforma 1",
    "2026-12-02T18:00:00.000Z",
    async (url, init) => {
      assert.equal(url, "https://routes.googleapis.com/directions/v2:computeRoutes");
      assert.equal(init.headers["X-Goog-Api-Key"], "maps-key-test");
      const body = JSON.parse(init.body);
      assert.equal(body.origin.location.latLng.latitude, 19.43);
      assert.equal(body.destination.address, "Av. Reforma 1");
      assert.equal(body.travelMode, "DRIVE");
      return jsonRes({ routes: [{ duration: "1200s", distanceMeters: 5400 }] });
    },
  );
  assert.equal(travel.travel_seconds, 1200);
  assert.equal(travel.duration_text, "20 min");
  assert.equal(travel.leave_by, "2026-12-02T17:40:00.000Z");

  const secs = await maps.getTravelSeconds({ lat: 19.43, lng: -99.13 }, "Destino", async () =>
    jsonRes({ routes: [{ duration: "600s" }] }),
  );
  assert.equal(secs, 600);

  const placesRes = await maps.searchPlaces(
    "farmacia",
    19.43,
    -99.13,
    "2026-10-20T20:00:00Z",
    async (url, init) => {
      assert.equal(url, "https://places.googleapis.com/v1/places:searchText");
      const body = JSON.parse(init.body);
      assert.equal(body.locationBias.circle.radius, 5000);
      return jsonRes({
        places: [
          {
            displayName: { text: "Farmacia Centro" },
            formattedAddress: "Calle 1",
            location: { latitude: 19.43, longitude: -99.13 },
            businessStatus: "OPERATIONAL",
            currentOpeningHours: { openNow: true },
            regularOpeningHours: {
              periods: [{ open: { day: 2, hour: 8, minute: 0 }, close: { day: 2, hour: 15, minute: 0 } }],
              weekdayDescriptions: ["martes: 8:00-15:00"],
            },
            utcOffsetMinutes: -360,
          },
        ],
      });
    },
  );
  assert.equal(placesRes.places.length, 1);
  assert.equal(placesRes.places[0].name, "Farmacia Centro");
  assert.equal(placesRes.places[0].open_now, true);
  assert.equal(placesRes.places[0].open_at_requested_time, true);
}

// --- 11. initGoogle + executor GoogleHooks ---
{
  googleIndex.initGoogle();
  secureStore.__clearStore();
  auth.clearAccessTokenCache();
  // Not connected -> tools return clear error
  const notConn = await runTool("read_recent_emails", {});
  assert.match(notConn.error, /Conecta tu cuenta de Google/);

  // Connect with fake fetch and verify create_event / delete_event hooks
  secureStore.setItem("google_oauth_refresh_token", "ref_hooks");
  const calls = [];
  auth.setGoogleFetch(async (url, init = {}) => {
    if (url === "https://oauth2.googleapis.com/token") {
      return jsonRes({ access_token: "tok_h", expires_in: 3600 });
    }
    calls.push({ method: init.method ?? "GET", url });
    if (url.endsWith("/events") && init.method === "POST") {
      return jsonRes({ id: "g_created_evt" });
    }
    if (url.includes("/events/g_created_evt") && init.method === "DELETE") {
      return new Response(null, { status: 204 });
    }
    return jsonRes({ id: "g_task_1" });
  });

  const start = new Date(Date.now() + 24 * 3600_000).toISOString();
  const end = new Date(Date.now() + 25 * 3600_000).toISOString();
  const created = await runTool("create_event", { summary: "Hook test", start, end });
  assert.ok(!("error" in created));
  const stored = await eventsRepo.getEvent(created.id);
  assert.equal(stored.google_event_id, "g_created_evt");

  const deleted = await runTool("delete_event", { event_id: created.id });
  assert.ok(!("error" in deleted));
  assert.ok(calls.some((c) => c.method === "DELETE" && c.url.includes("g_created_evt")));

  auth.setGoogleFetch(null);
}

console.log("verifyGoogle: all assertions passed");
