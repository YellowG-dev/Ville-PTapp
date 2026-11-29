// test-consent.mjs — nothing reaches the cloud without consent C1 (Step 10
// Phase 3). Run: node test-consent.mjs
//
// Byte-identical in all four client repos (the storage prefix is read from
// src/config.jsx). Three parts:
//
//   1. consentState, the pure rule in consent.js: none / current / outdated /
//      withdrawn / superseded rows.
//   2. The upload gate in sync.js, with a fake Supabase client: while uploads
//      are not allowed, flushNow makes no request and the queue is unchanged;
//      pullAndMerge still reads; once allowed, it sends. Every configureSync
//      closes the gate again.
//   3. The real app in a fake browser with the network stubbed (same method as
//      test-notes.mjs and test-steps-autotick.mjs): the consent screen, the
//      decline paths, a failed consent read, withdrawal and the C2-before-
//      connect rule.
import { JSDOM } from "jsdom";
import fs from "fs";
import { execSync } from "child_process";
import * as esbuild from "esbuild";
import assert from "node:assert/strict";

let pass = 0, fail = 0;
const ok = (name, fn) => {
  try {
    const r = typeof fn === "function" ? fn() : fn;
    if (r === false) throw new Error("condition is false");
    pass++; console.log(`  ok   ${name}`);
  } catch (err) { fail++; console.log(`  FAIL ${name}\n       ${String(err.message).split("\n")[0]}`); }
};
const done = () => { console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0); };
process.on("uncaughtException", (e) => { console.log("FAIL (crash): " + e.message); fail++; done(); });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const clone = (o) => JSON.parse(JSON.stringify(o));

const { consentState, CONSENT_VERSION, CONSENT_TEXTS, NOTICE_URL } = await import("./src/core/consent.js");

/* ---------------------------- 1. consentState ------------------------------ */
console.log("--- 1. consentState ---");
const row = (code, o = {}) => ({ id: `${code}-${Math.random()}`, user_id: "u", code, text_version: CONSENT_VERSION,
  language: "fi", given_at: "2026-11-28T10:00:00Z", ended_at: null, end_reason: null, ...o });

ok("version and notice URL as decided", () => {
  assert.equal(CONSENT_VERSION, "2026-11-28-v1");
  assert.equal(NOTICE_URL, "https://coach.yellowg.fi/privacy.html");
});
ok("texts exist for C1 and C2 in both languages, with titles", () => {
  for (const c of ["C1", "C2"]) for (const k of ["fi", "en", "title_fi", "title_en"]) assert.ok(CONSENT_TEXTS[c][k].length > 10, `${c}.${k}`);
});
ok("no rows: both none, empty detail", () => {
  const s = consentState([]);
  assert.equal(s.C1, "none"); assert.equal(s.C2, "none");
  assert.equal(s.detail.C1.given_at, null); assert.equal(s.detail.C1.end_reason, null);
});
ok("null or junk rows do not throw", () => {
  assert.equal(consentState(null).C1, "none");
  assert.equal(consentState([null, {}, { code: "C3" }]).C1, "none");
});
ok("active row on the current version: current, with its date", () => {
  const s = consentState([row("C1")]);
  assert.equal(s.C1, "current"); assert.equal(s.C2, "none");
  assert.equal(s.detail.C1.given_at, "2026-11-28T10:00:00Z");
});
ok("active row on another version: outdated, with that version", () => {
  const s = consentState([row("C1", { text_version: "2026-01-01-v0" })]);
  assert.equal(s.C1, "outdated"); assert.equal(s.detail.C1.text_version, "2026-01-01-v0");
});
ok("withdrawn: none, and the detail says withdrawn with its date", () => {
  const s = consentState([row("C2", { ended_at: "2026-11-29T08:00:00Z", end_reason: "withdrawn" }), row("C1")]);
  assert.equal(s.C2, "none"); assert.equal(s.C1, "current");
  assert.equal(s.detail.C2.end_reason, "withdrawn"); assert.equal(s.detail.C2.ended_at, "2026-11-29T08:00:00Z");
});
ok("superseded old row + active new row: current, detail is the newest", () => {
  const s = consentState([
    row("C1", { text_version: "old", given_at: "2026-10-01T00:00:00Z", ended_at: "2026-11-28T10:00:00Z", end_reason: "superseded" }),
    row("C1", { given_at: "2026-11-28T10:00:00Z" }),
  ]);
  assert.equal(s.C1, "current"); assert.equal(s.detail.C1.end_reason, null);
});
ok("superseded rows alone never count as current", () => {
  const s = consentState([row("C1", { ended_at: "2026-11-28T10:00:00Z", end_reason: "superseded" })]);
  assert.equal(s.C1, "none");
});
ok("an explicit version argument is honoured", () => assert.equal(consentState([row("C1")], "v2").C1, "outdated"));
ok("C3 rows are ignored", () => assert.deepEqual(Object.keys(consentState([row("C3")])).sort(), ["C1", "C2", "detail"]));

/* -------------------------- 2. the upload gate ----------------------------- */
console.log("--- 2. upload gate in sync.js (fake client) ---");
const TMP = "/tmp/test-consent";
fs.mkdirSync(TMP, { recursive: true });
fs.writeFileSync(`${TMP}/fake-supabase.mjs`, `
let client = null;
export function __setClient(c) { client = c; }
export function getClient() { return client; }
`);
await esbuild.build({
  entryPoints: ["src/core/sync.js"], bundle: true, format: "esm", platform: "node",
  outfile: `${TMP}/sync.bundle.mjs`, logLevel: "error",
  plugins: [{ name: "fake-supabase", setup(b) {
    // External, so the bundle and this test share ONE instance of the fake.
    b.onResolve({ filter: /supabase\.js$/ }, () => ({ path: `${TMP}/fake-supabase.mjs`, external: true }));
  } }],
});
const S = await import(`${TMP}/sync.bundle.mjs?${Date.now()}`);
const { __setClient } = await import(`${TMP}/fake-supabase.mjs`);

const requests = [];
const fakeClient = {
  from(table) {
    const sel = { eq() { return sel; }, maybeSingle() { requests.push({ table, op: "select" }); return Promise.resolve({ data: null, error: null }); },
      then(res, rej) { requests.push({ table, op: "select" }); return Promise.resolve({ data: [], error: null }).then(res, rej); } };
    return {
      select: () => sel,
      upsert: (rows) => { requests.push({ table, op: "upsert", rows: clone(rows) }); return Promise.resolve({ error: null }); },
      delete: () => { const d = { eq: () => d, in: () => { requests.push({ table, op: "delete" }); return Promise.resolve({ error: null }); } }; return d; },
    };
  },
};
__setClient(fakeClient);
const mem = {};
const store = { loadJSON: async (k, d) => (k in mem ? clone(mem[k]) : d), saveJSON: async (k, v) => { mem[k] = clone(v); } };
const writes = () => requests.filter((r) => r.op !== "select");

ok("sync.js exports setUploadsAllowed", () => assert.equal(typeof S.setUploadsAllowed, "function"));
await S.configureSync({ store, userId: "u1", onStateChange: () => {} });
// Without this, every "no request" check below would pass on a null client.
ok("the fake client is wired in (sync is on for u1)", () => assert.equal(S.isSyncing(), true));
S.queueLogDay("2026-11-20", { done: { a: true } });
await wait(20);
const queuedBefore = clone(mem.syncPending);
await S.flushNow();
ok("not allowed (the default after configureSync): flushNow makes no request", () => assert.equal(requests.length, 0));
ok("not allowed: the queue is unchanged", () => {
  assert.deepEqual(mem.syncPending, queuedBefore);
  assert.deepEqual(Object.keys(mem.syncPending.logs), ["2026-11-20"]);
});
const merged = await S.pullAndMerge({ log: { "2026-11-21": { done: { b: true } } }, overrides: {}, settings: {} });
ok("not allowed: pullAndMerge still reads and merges", () => {
  assert.ok(merged && merged.log["2026-11-21"], "merged log returned");
  assert.ok(requests.some((r) => r.table === "day_logs" && r.op === "select"));
});
await S.flushNow();
ok("not allowed: still nothing written after the pull queued a day", () => assert.equal(writes().length, 0));
S.setUploadsAllowed?.(true);
await S.flushNow();
ok("allowed: flushNow sends the queued days", () => {
  const up = writes().filter((r) => r.table === "day_logs" && r.op === "upsert");
  assert.equal(up.length, 1);
  assert.deepEqual(up[0].rows.map((r) => r.day).sort(), ["2026-11-20", "2026-11-21"]);
});
ok("allowed: the queue empties once the server confirms", () => assert.deepEqual(Object.keys(mem.syncPending.logs), []));
await S.configureSync({ store, userId: "u2", onStateChange: () => {} });
const before = writes().length;
S.queueLogDay("2026-11-22", { done: { c: true } });
await S.flushNow();
ok("a new configureSync (next sign-in) closes the gate again", () => assert.equal(writes().length, before));
S.setUploadsAllowed?.(false);
await S.configureSync({ store, userId: null, onStateChange: () => {} }); // stop the debounce from sending later

/* ---------------------- 3. the app, network stubbed ------------------------ */
console.log("--- 3. the app (real bundle, network stubbed) ---");
const prefix = (fs.readFileSync("src/config.jsx", "utf8").match(/STORAGE_PREFIX\s*=\s*"([^"]+)"/) || [])[1];
ok("storage prefix found in src/config.jsx", Boolean(prefix));
if (!prefix) done();

const BUNDLE = `${TMP}/app-bundle.js`;
execSync(`npx esbuild src/entry.jsx --bundle --outfile=${BUNDLE} --loader:.jsx=jsx --log-level=error`);
const bundle = fs.readFileSync(BUNDLE, "utf8");

const UID = "00000000-0000-4000-8000-0000000000cc";
const pad = (n) => String(n).padStart(2, "0");
const now = new Date();
const today = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
const jwt = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const exp = Math.floor(Date.now() / 1000) + 3600;
const session = {
  access_token: `x.${jwt({ sub: UID, exp, email: "c@example.com", role: "authenticated" })}.y`,
  token_type: "bearer", expires_in: 3600, expires_at: exp, refresh_token: "r1",
  user: { id: UID, email: "c@example.com", aud: "authenticated", role: "authenticated" },
};
const LOCAL_LOG = { [today]: { done: { "local-only": true }, notes: "Logged on this phone" } };

/**
 * One fresh browser per scenario. `server` is the stubbed database: its
 * consents and wearable connections change as the app calls the RPCs.
 */
async function boot({ signedIn = true, consents = [], connections = [], consentsFail = false } = {}) {
  const dom = new JSDOM(`<!DOCTYPE html><div id="root"></div>`, {
    url: "https://yellowg-dev.github.io/Test-PTapp/", runScripts: "outside-only", pretendToBeVisual: true,
  });
  const w = dom.window;
  const server = { consents: clone(consents), connections: clone(connections), consentsFail, n: 0 };
  const calls = [];
  w.fetch = async (url, opt = {}) => {
    const u = String(url);
    const method = (opt.method || "GET").toUpperCase();
    const body = opt.body ? String(opt.body) : null;
    calls.push({ u, method, body });
    let status = 200, json = [];
    if (u.includes("/rest/v1/consents")) {
      // 500, not 503: postgrest-js retries a 503 by itself, which only delays the failure.
      if (server.consentsFail) { status = 500; json = { message: "stubbed failure", code: "XX000" }; }
      else json = server.consents;
    } else if (u.includes("/rest/v1/rpc/give_consent")) {
      const b = JSON.parse(body);
      server.consents.forEach((r) => { if (r.code === b.p_code && !r.ended_at) { r.ended_at = new Date().toISOString(); r.end_reason = "superseded"; } });
      const r = { id: `srv-${++server.n}`, user_id: UID, code: b.p_code, text_version: b.p_version, language: b.p_language,
        given_at: new Date().toISOString(), ended_at: null, end_reason: null };
      server.consents.push(r);
      json = r;
    } else if (u.includes("/rest/v1/rpc/withdraw_consent")) {
      const b = JSON.parse(body);
      const codes = b.p_code === "C1" ? ["C1", "C2"] : ["C2"];
      server.consents.forEach((r) => { if (codes.includes(r.code) && !r.ended_at) { r.ended_at = new Date().toISOString(); r.end_reason = "withdrawn"; } });
      server.connections = [];
      json = { code: b.p_code };
    } else if (u.includes("/rest/v1/day_logs") && method === "GET") json = [];
    else if (u.includes("/rest/v1/user_settings") && method === "GET") json = null;
    else if (u.includes("/rest/v1/wearable_connections")) json = server.connections;
    else if (u.includes("/functions/v1/wearable-connect")) json = { url: "https://example.invalid/authorize" };
    else if (u.includes("/functions/v1/")) json = { ok: true };
    const text = JSON.stringify(json);
    return { ok: status < 300, status, statusText: status < 300 ? "OK" : "Error",
      headers: { get: (h) => (/content-type/i.test(h) ? "application/json" : null) }, json: async () => json, text: async () => text };
  };
  if (signedIn) w.localStorage.setItem(prefix + "auth", JSON.stringify(session));
  w.localStorage.setItem(prefix + "log", JSON.stringify(LOCAL_LOG));
  w.eval(bundle);
  await wait(1800);
  const doc = w.document;
  const screen = () => doc.querySelector("[data-consent-screen]");
  const buttons = () => [...doc.querySelectorAll("button")];
  const byText = (t) => buttons().find((b) => b.textContent.trim() === t);
  const click = async (el, ms = 600) => { assert.ok(el, "element to click is on screen"); el.click(); await wait(ms); };
  const tick = async (code) => click(doc.querySelector(`input[data-consent="${code}"]`), 100);
  const uploads = () => calls.filter((c) => c.method === "POST" && /\/rest\/v1\/(day_logs|day_overrides|user_settings)/.test(c.u));
  const rpc = (name) => calls.filter((c) => c.u.includes(`/rest/v1/rpc/${name}`)).map((c) => JSON.parse(c.body));
  const pending = () => JSON.parse(w.localStorage.getItem(prefix + "syncPending") || "{}");
  const log = () => JSON.parse(w.localStorage.getItem(prefix + "log") || "{}");
  const openSettings = async () => click(buttons().find((b) => /settings/i.test(b.getAttribute("aria-label") || "")) || byText("Settings"));
  return { w, doc, server, calls, screen, byText, click, tick, uploads, rpc, pending, log, openSettings, close: () => w.close() };
}

console.log("  · signed in, no consent rows");
{
  const a = await boot();
  ok("the app read this person's consents, named by id", () =>
    assert.ok(a.calls.some((c) => c.u.includes("/rest/v1/consents") && c.u.includes(`user_id=eq.${UID}`))));
  ok("the consent screen is shown", () => assert.ok(a.screen()));
  ok("it links to the privacy notice", () => assert.ok(a.screen().querySelector(`a[href="${NOTICE_URL}"]`)));
  ok("C1 is shown unticked; C2 is not offered without a wearable", () => {
    const c1 = a.doc.querySelector('input[data-consent="C1"]');
    assert.ok(c1 && !c1.checked);
    assert.equal(a.doc.querySelector('input[data-consent="C2"]'), null);
  });
  ok("Continue is disabled until C1 is ticked", () => assert.equal(a.byText("Continue").disabled, true));
  await wait(3200); // past the 2.5 s upload debounce
  ok("no upload while the screen is open", () => assert.equal(a.uploads().length, 0));
  ok("the local day is kept in the queue, not dropped", () => assert.ok(today in (a.pending().logs || {})));
  ok("no wearable sync without consent", () => assert.ok(!a.calls.some((c) => c.u.includes("/functions/v1/wearable-sync"))));
  await a.tick("C1");
  ok("ticking C1 enables Continue", () => assert.equal(a.byText("Continue").disabled, false));
  await a.click(a.byText("Continue"), 1200);
  ok("Continue gives C1 on the current text, in the chosen language", () =>
    assert.deepEqual(a.rpc("give_consent"), [{ p_code: "C1", p_version: CONSENT_VERSION, p_language: "en" }]));
  ok("the screen closes", () => assert.equal(a.screen(), null));
  ok("the upload happens, carrying the local day", () => {
    const up = a.uploads().filter((c) => c.u.includes("/rest/v1/day_logs"));
    assert.ok(up.length >= 1, "a day_logs upload");
    assert.ok(up.some((c) => c.body.includes(today) && c.body.includes("Logged on this phone")));
  });
  await a.openSettings();
  ok("Settings → Privacy and consents shows C1 given and C2 not given", () => {
    const sec = a.doc.querySelector("[data-privacy-consents]");
    assert.ok(sec, "section present");
    assert.match(a.doc.querySelector('[data-consent-row="C1"]').textContent, /Given \d+\.\d+\.\d{4}/);
    assert.match(a.doc.querySelector('[data-consent-row="C2"]').textContent, /Not given/);
    assert.ok(sec.querySelector(`a[href="${NOTICE_URL}"]`));
  });
  a.close();
}

console.log("  · signed out");
{
  const a = await boot({ signedIn: false });
  ok("no consent screen", () => assert.equal(a.screen(), null));
  ok("no consent read", () => assert.ok(!a.calls.some((c) => c.u.includes("/rest/v1/consents"))));
  ok("the local log is on screen as before", () => assert.ok(a.doc.querySelector("textarea").value === "Logged on this phone"));
  a.close();
}

console.log("  · consent read fails");
{
  const a = await boot({ consentsFail: true });
  ok("no consent screen (never a lock-out)", () => assert.equal(a.screen(), null));
  ok("the app is usable: the log is on screen", () => assert.ok(a.doc.querySelector("textarea").value === "Logged on this phone"));
  await wait(3200);
  ok("no upload", () => assert.equal(a.uploads().length, 0));
  ok("the local day stays queued", () => assert.ok(today in (a.pending().logs || {})));
  ok("the local log is untouched", () => assert.deepEqual(a.log(), LOCAL_LOG));
  a.server.consentsFail = false;
  a.w.dispatchEvent(new a.w.Event("online"));
  await wait(1200);
  ok("back online: the read is retried and the screen appears", () => assert.ok(a.screen()));
  ok("still no upload before consent", () => assert.equal(a.uploads().length, 0));
  a.close();
}

console.log("  · current C1 already given");
{
  const a = await boot({ consents: [row("C1", { user_id: UID })] });
  ok("no consent screen", () => assert.equal(a.screen(), null));
  await wait(1500);
  ok("uploads run", () => assert.ok(a.uploads().some((c) => c.u.includes("/rest/v1/day_logs"))));
  a.close();
}

console.log("  · C1 on an older text");
{
  const a = await boot({ consents: [row("C1", { user_id: UID, text_version: "2026-01-01-v0" })] });
  ok("the consent screen is shown and says the texts changed", () => {
    assert.ok(a.screen());
    assert.match(a.screen().textContent, /The consent texts have changed/);
  });
  ok("no upload on an outdated C1", () => assert.equal(a.uploads().length, 0));
  a.close();
}

console.log("  · wearable connected, C2 left unticked");
{
  const conn = [{ user_id: UID, vendor: "oura", status: "active", connected_at: null, last_synced_at: null }];
  const a = await boot({ connections: conn });
  ok("C2 is offered, unticked", () => {
    const c2 = a.doc.querySelector('input[data-consent="C2"]');
    assert.ok(c2 && !c2.checked);
  });
  ok("no wearable sync before consent", () => assert.ok(!a.calls.some((c) => c.u.includes("/functions/v1/wearable-sync"))));
  await a.tick("C1");
  await a.click(a.byText("Continue"));
  ok("Continue without C2 asks first, and gives nothing yet", () => {
    assert.match(a.screen().textContent, /disconnects Oura \/ Polar and deletes the wearable history/);
    assert.equal(a.rpc("give_consent").length, 0);
  });
  await a.click(a.byText("Back"), 200);
  ok("Back returns to the screen with nothing done", () => assert.ok(a.byText("Continue") && a.rpc("withdraw_consent").length === 0));
  await a.click(a.byText("Continue"));
  await a.click(a.byText("Disconnect and delete"), 1500);
  ok("Disconnect and delete: C1 given, then C2 withdrawn (which deletes)", () => {
    assert.deepEqual(a.rpc("give_consent").map((b) => b.p_code), ["C1"]);
    assert.deepEqual(a.rpc("withdraw_consent"), [{ p_code: "C2" }]);
  });
  ok("the screen closes and uploads run", () => {
    assert.equal(a.screen(), null);
    assert.ok(a.uploads().some((c) => c.u.includes("/rest/v1/day_logs")));
  });
  ok("still no wearable sync (no C2)", () => assert.ok(!a.calls.some((c) => c.u.includes("/functions/v1/wearable-sync"))));
  a.close();
}

console.log("  · wearable connected, C1 and C2 ticked");
{
  const conn = [{ user_id: UID, vendor: "oura", status: "active", connected_at: null, last_synced_at: null }];
  const a = await boot({ connections: conn });
  await a.tick("C1");
  await a.tick("C2");
  await a.click(a.byText("Continue"), 1500);
  ok("both given, C1 first", () => assert.deepEqual(a.rpc("give_consent").map((b) => b.p_code), ["C1", "C2"]));
  ok("nothing withdrawn", () => assert.equal(a.rpc("withdraw_consent").length, 0));
  ok("the wearable sync runs once both are current", () => assert.ok(a.calls.some((c) => c.u.includes("/functions/v1/wearable-sync"))));
  a.close();
}

console.log("  · Use without an account");
{
  const a = await boot();
  await a.click(a.byText("Use without an account"));
  ok("it asks first", () => assert.match(a.screen().textContent, /You are signed out on this phone/));
  await a.click(a.byText("Sign out"), 1200);
  ok("signed out: no session left in storage", () => assert.equal(a.w.localStorage.getItem(prefix + "auth"), null));
  ok("the screen is gone and the app continues", () => {
    assert.equal(a.screen(), null);
    assert.ok(a.doc.querySelector("textarea").value === "Logged on this phone");
  });
  ok("the local log is untouched", () => assert.deepEqual(a.log(), LOCAL_LOG));
  ok("nothing was uploaded or given", () => assert.ok(a.uploads().length === 0 && a.rpc("give_consent").length === 0));
  a.close();
}

console.log("  · Connect needs C2");
{
  const a = await boot({ consents: [row("C1", { user_id: UID })] });
  await a.openSettings();
  const connect = [...a.doc.querySelectorAll("button")].find((b) => b.textContent.trim() === "Connect");
  await a.click(connect, 300);
  ok("Connect without C2 shows the C2 text first", () => {
    const p = a.doc.querySelector("[data-c2-prompt]");
    assert.ok(p);
    assert.ok(p.textContent.includes(CONSENT_TEXTS.C2.en));
    assert.ok(!a.calls.some((c) => c.u.includes("/functions/v1/wearable-connect")));
  });
  await a.tick("C2");
  await a.click([...a.doc.querySelectorAll("[data-c2-prompt] button")].find((b) => b.textContent.trim() === "Continue"), 1500);
  ok("ticked: C2 given, then the connect flow starts", () => {
    assert.deepEqual(a.rpc("give_consent").map((b) => b.p_code), ["C2"]);
    const iC2 = a.calls.findIndex((c) => c.u.includes("/rpc/give_consent"));
    const iConn = a.calls.findIndex((c) => c.u.includes("/functions/v1/wearable-connect"));
    assert.ok(iC2 >= 0 && iConn > iC2, "connect after the consent");
  });
  a.close();
}

console.log("  · withdrawing in Settings");
{
  const conn = [{ user_id: UID, vendor: "oura", status: "active", connected_at: null, last_synced_at: null }];
  const a = await boot({ consents: [row("C1", { user_id: UID }), row("C2", { user_id: UID })], connections: conn });
  await a.openSettings();
  const withdrawIn = (code) => a.doc.querySelector(`[data-consent-row="${code}"]`).querySelector("button");
  await a.click(withdrawIn("C2"), 200);
  ok("C2 withdraw states the consequence first", () =>
    assert.match(a.doc.querySelector('[data-consent-row="C2"]').textContent, /deletes the wearable history/));
  await a.click(a.byText("Withdraw and delete"), 1500);
  ok("C2 withdrawn; still signed in; C2 now reads withdrawn", () => {
    assert.deepEqual(a.rpc("withdraw_consent"), [{ p_code: "C2" }]);
    assert.ok(a.w.localStorage.getItem(prefix + "auth"));
    assert.match(a.doc.querySelector('[data-consent-row="C2"]').textContent, /Withdrawn \d+\.\d+\.\d{4}/);
  });
  ok("connections reloaded: Oura reads not connected", () => assert.match(a.doc.body.textContent, /not connected/));
  await a.click(withdrawIn("C1"), 200);
  ok("C1 withdraw states the consequence first", () =>
    assert.match(a.doc.querySelector('[data-consent-row="C1"]').textContent, /This ends coaching\. Your coach loses access now/));
  await a.click(a.byText("Withdraw and sign out"), 1500);
  ok("C1 withdrawn, then signed out", () => {
    assert.deepEqual(a.rpc("withdraw_consent").map((b) => b.p_code), ["C2", "C1"]);
    assert.equal(a.w.localStorage.getItem(prefix + "auth"), null);
  });
  ok("the training log stays on the phone", () => assert.deepEqual(a.log()[today], LOCAL_LOG[today]));
  a.close();
}

console.log("  · Finnish");
{
  const a = await boot();
  await a.click([...a.screen().querySelectorAll("button")].find((b) => b.textContent.trim() === "FI"), 200);
  ok("FI shows the Finnish C1 text verbatim", () => assert.ok(a.screen().textContent.includes(CONSENT_TEXTS.C1.fi)));
  await a.tick("C1");
  await a.click(a.byText("Jatka"), 1200);
  ok("consent recorded in Finnish", () => assert.deepEqual(a.rpc("give_consent").map((b) => b.p_language), ["fi"]));
  a.close();
}

done();
