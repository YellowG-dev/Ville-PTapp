/**
 * test-garmin-status.mjs — the Garmin line in Settings.
 *
 * Run:  node test-garmin-status.mjs      (plain node, no network, no browser)
 *
 * Garmin is fetched by the server for one person. The line exists so that a
 * sync that stops (an expired key above all) is seen, not guessed from missing
 * sessions. Identical across the four client repos.
 */
import assert from "node:assert/strict";
import fs from "node:fs";

let pass = 0, fail = 0;
const ok = async (name, fn) => {
  try { await fn(); pass++; console.log(`  ok   ${name}`); }
  catch (err) { fail++; console.log(`  FAIL ${name}\n       ${err.message.split("\n")[0]}`); }
};
const src = fs.readFileSync(new URL("./src/core/wearables.js", import.meta.url), "utf8")
  .replace(/^import .*supabase\.js";\n/m, "const getClient = () => globalThis.__c, isConfigured = () => true;\n")
  .replace(/^import .*config\.jsx";\n/m, "const SUPABASE_URL = '', SUPABASE_PUBLISHABLE_KEY = '';\n")
  .replace('from "./cardio.js"', `from "${new URL("./src/core/cardio.js", import.meta.url)}"`);
const { garminLabel, loadGarminStatus } = await import("data:text/javascript;base64," + Buffer.from(src).toString("base64"));

const NOW = Date.parse("2026-12-28T15:00:00Z");
const ago = (h) => new Date(NOW - h * 3600000).toISOString();
const label = (last_synced_at, last_error = null, allowed = true) => garminLabel({ last_synced_at, last_error }, allowed, NOW);

await ok("no Garmin row: no line at all, so clients never see it", () => assert.equal(garminLabel(null), null));
await ok("a normal sync: time shown, no warning, also after the 15 h night gap", () => {
  for (const h of [0.1, 15.5]) { const l = label(ago(h)); assert.match(l.text, /^synced \d+ Dec/); assert.equal(l.warn, false); }
});
await ok("an expired key says what to do and when it last worked", () => {
  const l = label(ago(9), "garmin token failed (401)");
  assert.equal(l.warn, true); assert.match(l.text, /create a new one in Garmin/); assert.match(l.text, /Last worked 28 Dec/);
});
await ok("any other failure warns, without showing the raw error", () => {
  const l = label(ago(9), "garmin metrics-service failed (500)");
  assert.equal(l.warn, true); assert.doesNotMatch(l.text, /500|metrics/);
});
await ok("one unread run file is not a failed sync", () => assert.equal(label(ago(1), "run file: garmin download-service failed (429)").warn, false));
await ok("nor is a fault in Body Battery or the zones", () => assert.equal(label(ago(1), "extras: garmin usersummary-service failed (500)").warn, false));
await ok("silence for more than a day warns, even with no error stored", () => {
  assert.equal(label(ago(25)).warn, false);
  const l = label(ago(27)); assert.equal(l.warn, true); assert.match(l.text, /^no sync since/);
});
await ok("before the first sync, and without consent", () => {
  assert.deepEqual(label(null), { text: "waiting for the first sync", warn: false });
  assert.match(label(ago(1), null, false).text, /needs your wearable consent/);
});
await ok("the read names the person; no id, an error or a crash gives null", async () => {
  const seen = [];
  const client = (res) => ({ from: (t) => { const q = { select: () => q, eq: (k, v) => { seen.push([t, k, v]); return q; }, maybeSingle: async () => res() }; return q; } });
  globalThis.__c = client(() => ({ data: { last_synced_at: ago(1), last_error: null }, error: null }));
  assert.ok(await loadGarminStatus("me"));
  assert.deepEqual(seen, [["garmin_sync_state", "user_id", "me"]]);
  assert.equal(await loadGarminStatus(null), null);
  assert.equal(seen.length, 1);
  globalThis.__c = client(() => ({ data: null, error: { message: "x" } })); assert.equal(await loadGarminStatus("me"), null);
  globalThis.__c = client(() => { throw new Error("offline"); }); assert.equal(await loadGarminStatus("me"), null);
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
