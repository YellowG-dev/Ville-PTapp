/**
 * test-two-devices.mjs — one session recorded by two devices is one session.
 *
 * Run:  node test-two-devices.mjs      (plain node, no network, no browser)
 *
 * 28 Dec 2026, when Garmin joined Oura and Polar. Oura syncs when the app
 * opens and Garmin twice a day, so Garmin's copy usually arrives AFTER the
 * client has answered Oura's. It must not be offered again, and a merged pair
 * counts once. Identical across the four client repos.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import { matchDay, dedupe, isRealSession, activityFromWorkout, weeklyCardioMinutes } from "./src/core/cardio.js";
import { resolveSchedule } from "./src/core/engine.js";

let pass = 0, fail = 0;
const ok = (name, fn) => {
  try { fn(); pass++; console.log(`  ok   ${name}`); }
  catch (err) { fail++; console.log(`  FAIL ${name}\n       ${err.message.split("\n")[0]}`); }
};

const MON = new Date(2026, 9, 5), DAY = "2026-10-05";
const num = (id, name) => ({ id, name, type: "number" });
const PROGRAM = {
  id: "t", clientName: "T", slots: ["cardio", "strength"],
  cardioTypes: [{ id: "run", label: "Run", sports: ["running"], slot: "cardio" }],
  blocks: {
    cardio: { zone2: { label: "Zone 2", exercises: [{ id: "cv-z2", name: "Zone 2" }, num("dur", "Duration")], cardio: { durationTaskId: "dur", sports: ["running", "walking"] } } },
    strength: { a: { label: "Session A", cat: "strength", exercises: [] } },
  },
  schedule: { A: { 1: { cardio: "zone2", strength: "a" } }, B: { 1: { cardio: "zone2", strength: "a" } } },
  daily: [], tracking: {}, slotMeta: {}, slotOptions: {},
};
const w = (vendor, id, sport, hhmm, min, over = {}) => ({
  vendor, vendor_session_id: id, sport, day: DAY, started_at: `${DAY}T${hhmm}:00Z`, duration_minutes: min,
  distance_km: null, hr_avg: 140, hr_max: 160, source: vendor === "oura" ? "workout_heart_rate" : null, ...over,
});
const match = (list, ov = {}) => matchDay(MON, resolveSchedule(MON, "auto", ov, PROGRAM), list, PROGRAM, ov);
const offered = (m) => [...Object.values(m.planned), ...m.extras, ...m.nonCardio.map((x) => x.workout)].map((x) => `${x.vendor}:${x.vendor_session_id}`);
const ouraRun = w("oura", "O1", "running", "10:01", 44), garminRun = w("garmin", "G1", "running", "10:00", 45);
const ouraGym = w("oura", "O2", "strengthTraining", "15:01", 60), garminGym = w("garmin", "G2", "strengthTraining", "15:00", 60);

console.log("\nMerging");
ok("Garmin beats Oura, in either order", () => {
  for (const l of [[ouraRun, garminRun], [garminRun, ouraRun]]) assert.deepEqual(dedupe(l).map((x) => x.vendor), ["garmin"]);
});
ok("Polar still beats both", () => assert.deepEqual(dedupe([ouraRun, garminRun, w("polar", "P1", "running", "10:00", 45)]).map((x) => x.vendor), ["polar"]));
ok("a Garmin session is real without a source, also a short walk", () => assert.equal(isRealSession(w("garmin", "G9", "walking", "08:00", 12)), true));
ok("nothing answered: each session offered once, from Garmin", () => assert.deepEqual(offered(match([garminGym, ouraGym, garminRun, ouraRun])).sort(), ["garmin:G1", "garmin:G2"]));

console.log("\nThe second copy arrives after the client has answered");
ok("planned cardio confirmed from Oura", () => assert.deepEqual(offered(match([garminRun, ouraRun], { [DAY]: { dismissedWorkouts: ["oura:O1"] } })), []));
ok("strength OK'd from Oura", () => assert.deepEqual(offered(match([garminGym, ouraGym], { [DAY]: { activities: [activityFromWorkout(ouraGym, PROGRAM, { slot: "strength", block: "a" })] } })), []));
ok("extra confirmed from Oura; the week counts it once", () => {
  const ov = { [DAY]: { activities: [activityFromWorkout(ouraRun, PROGRAM)] } };
  assert.deepEqual(offered(match([garminRun, ouraRun], ov)), []);
  assert.equal(weeklyCardioMinutes(MON, {}, ov, PROGRAM), 44);
});
ok("the other way round: answered from Garmin, Oura arrives", () => assert.deepEqual(offered(match([ouraRun, garminRun], { [DAY]: { dismissedWorkouts: ["garmin:G1"] } })), []));
ok("another session the same day is still offered", () => assert.deepEqual(offered(match([garminGym, ouraGym, garminRun, ouraRun], { [DAY]: { dismissedWorkouts: ["oura:O1"] } })), ["garmin:G2"]));
ok("back to back, touching by a minute: answering one keeps the other", () => {
  const next = w("garmin", "G3", "running", "16:00", 20);
  assert.deepEqual(offered(match([next, garminGym, ouraGym], { [DAY]: { dismissedWorkouts: ["oura:O2"] } })), ["garmin:G3"]);
});
ok("an unanswered day, and a session with no time, behave as before", () => {
  assert.deepEqual(offered(match([w("oura", "O7", "running", "10:00", 30, { started_at: null })], { [DAY]: { dismissedWorkouts: ["oura:O1"] } })), ["oura:O7"]);
});

console.log("\nThe 30-day count");
// wearables.js imports config and supabase, so its own source is run with those
// two imports and the re-export removed.
const src = fs.readFileSync(new URL("./src/core/wearables.js", import.meta.url), "utf8")
  .replace(/^import .*supabase\.js";\n/m, "const getClient = () => null, isConfigured = () => false;\n")
  .replace(/^import .*config\.jsx";\n/m, "const SUPABASE_URL = '', SUPABASE_PUBLISHABLE_KEY = '';\n")
  .replace('from "./cardio.js"', `from "${new URL("./src/core/cardio.js", import.meta.url)}"`);
const { buildRecovery } = await import("data:text/javascript;base64," + Buffer.from(src).toString("base64"));
ok("two devices, two sessions: counts 2 and Garmin's minutes", () => {
  const r = buildRecovery([], [garminGym, ouraGym, garminRun, ouraRun], null, new Date("2026-10-06T12:00:00Z"));
  assert.equal(r.sessions30, 2);
  assert.equal(r.sessionMinutes30, 105);
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
