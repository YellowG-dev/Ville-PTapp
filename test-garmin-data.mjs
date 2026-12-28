/**
 * test-garmin-data.mjs — Garmin's charts and zones.
 *
 * Run:  node test-garmin-data.mjs      (plain node, no network, no browser)
 *
 * Three things must hold: nothing appears for a person without Garmin, a gap
 * never becomes a zero or a guess, and a programme that follows Garmin's zones
 * never shows a percentage-based number under the same zone name.
 * Identical across the four client repos.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import { zonesOn, vo2Points, batterySeries, weeklyZoneMinutes } from "./src/core/garmin.js";
import { zoneBpm, zoneForHr } from "./src/core/cardio.js";
import { buildSections } from "./src/core/engine.js";
import { validate } from "./src/core/program-schema.js";

let pass = 0, fail = 0;
const ok = async (name, fn) => {
  try { await fn(); pass++; console.log(`  ok   ${name}`); }
  catch (err) { fail++; console.log(`  FAIL ${name}\n       ${err.message.split("\n").slice(0, 6).join("\n       ")}`); }
};

const Z = [
  { from_day: "2026-12-28", z1: 103, z2: 127, z3: 140, z4: 149, z5: 157, max_hr: 178 },
  { from_day: "2027-02-01", z1: 105, z2: 130, z3: 143, z4: 152, z5: 161, max_hr: 178 },
];

console.log("no Garmin");
await ok("no rows: no zones and three empty charts", () => {
  for (const none of [[], null, undefined]) {
    assert.equal(zonesOn(none, "2027-01-01"), null);
    assert.deepEqual(vo2Points(none, { "2026-12-24": { numbers: { v: 41 } } }, "v"), []);
    assert.deepEqual(batterySeries(none, [{ day: "2026-12-28", readiness: 80 }], "2026-12-28"), []);
    assert.deepEqual(weeklyZoneMinutes(none, "2026-12-28"), []);
  }
});

console.log("zones");
await ok("each day uses the zones in force that day, and they change by themselves", () => {
  assert.deepEqual(zonesOn(Z, "2027-01-31").Z2, { lo: 127, hi: 139 });
  assert.deepEqual(zonesOn(Z, "2027-02-01").Z2, { lo: 130, hi: 142 });
  assert.deepEqual(zonesOn(Z, "2027-02-01").Z5, { lo: 161, hi: 178 });
  assert.equal(zonesOn(Z, "2026-12-27"), null);
});
await ok("floors that do not rise are refused", () => assert.equal(zonesOn([{ ...Z[0], z3: 120 }], "2027-01-01"), null));

const hrZones = [[1, 50, 60], [2, 60, 70], [3, 70, 80], [4, 80, 90], [5, 90, 100]]
  .map(([n, pctMin, pctMax]) => ({ id: `Z${n}`, label: `Zone ${n}`, pctMin, pctMax }));
const day = new Date(2027, 0, 4); // Monday
const w = (v) => Object.fromEntries(["A", "B"].map((k) => [k, Object.fromEntries([1, 2, 3, 4, 5, 6, 0].map((d) => [d, { cardio: v }]))]));
const program = {
  id: "t", clientName: "T", slots: ["cardio"], schedule: w("easy"), daily: [], tracking: {},
  slotMeta: { cardio: { label: "Cardio", color: "#112233", cat: "cardio" } },
  slotOptions: { cardio: [["easy", "Easy"], ["", "None"]] },
  hrZones, hrZonesSource: "garmin",
  blocks: { cardio: { easy: { label: "Easy", cat: "cardio", exercises: [
    { id: "a", name: "A", presc: "45 min in Zone 2", zones: ["Z2"] },
    { id: "b", name: "B", presc: "45 min in Zone 3–4", zones: ["Z3", "Z4"] },
    { id: "c", name: "C", presc: "4 min @ 90–95% HRmax", pctMin: 90, pctMax: 95 },
  ] } } },
};
const prescs = (p, watchZones) => buildSections(day, { weekType: "auto", hrMax: 180, watchZones }, p)
  .flatMap((s) => s.tasks).filter((t) => ["a", "b", "c"].includes(t.id)).map((t) => t.presc);
await ok("a programme on Garmin's zones shows them; the 4x4 stays on max heart rate", () => {
  assert.deepEqual(prescs(program, zonesOn(Z, "2027-01-04")),
    ["45 min in Zone 2 (127–139 bpm)", "45 min in Zone 3–4 (140–156 bpm)", "4 min @ 90–95% HRmax (162–171 bpm)"]);
});
await ok("zones not known yet: no bpm at all, never the percentage number", () => {
  assert.deepEqual(prescs(program, null).slice(0, 2), ["45 min in Zone 2", "45 min in Zone 3–4"]);
  assert.equal(zoneBpm("Z2", 180, program, null), null);
  assert.equal(zoneForHr(130, 180, program, null), null);
});
await ok("target line and logged zone follow Garmin", () => {
  const z = zonesOn(Z, "2027-01-04");
  assert.deepEqual(zoneBpm("Z2", 180, program, z), { lo: 127, hi: 139 });
  assert.equal(zoneForHr(139.4, 180, program, z).id, "Z2");
  assert.equal(zoneForHr(140, 180, program, z).id, "Z3");
  assert.equal(zoneForHr(185, 180, program, z).id, "Z5");
  assert.equal(zoneForHr(90, 180, program, z), null);
});
await ok("every other programme is unchanged, even if zones are passed in", () => {
  const { hrZonesSource, ...plain } = program;
  assert.deepEqual(zoneBpm("Z2", 180, plain, zonesOn(Z, "2027-01-04")), { lo: 108, hi: 126 });
  assert.equal(zoneForHr(126, 180, plain).id, "Z3");
  assert.equal(zoneForHr(180, 180, plain).id, "Z5");
  assert.equal(zoneForHr(130, null, plain), null);
  assert.equal(prescs(plain, zonesOn(Z, "2027-01-04"))[2], "4 min @ 90–95% HRmax (162–171 bpm)");
});
await ok("the schema accepts it, and refuses a wrong source, missing zones and unknown ids", () => {
  const errs = (p) => validate(p).errors.filter((e) => /zones/i.test(e));
  assert.deepEqual(errs(program), []);
  assert.equal(validate(program).warnings.some((x) => /hrZonesSource/.test(x)), false);
  assert.equal(errs({ ...program, hrZonesSource: "polar" }).length, 1);
  assert.ok(errs({ ...program, hrZones: hrZones.slice(1) }).length >= 1);
  const bad = structuredClone(program); bad.blocks.cardio.easy.exercises[0].zones = ["Z9"];
  assert.equal(errs(bad).length, 1);
});

console.log("VO2max");
await ok("typed values up to Garmin's first reading, Garmin after, in date order", () => {
  const log = { "2026-12-24": { numbers: { v: 41 } }, "2026-08-15": { numbers: { v: 39 } }, "2026-12-28": { numbers: { v: 99 } }, "2026-09-01": {} };
  const p = vo2Points([{ day: "2027-01-03", value: "42.04" }, { day: "2026-12-28", value: 41.8 }], log, "v");
  assert.deepEqual(p.map((x) => [x.day, x.value, x.from]), [
    ["2026-08-15", 39, "log"], ["2026-12-24", 41, "log"], ["2026-12-28", 41.8, "garmin"], ["2027-01-03", 42, "garmin"]]);
  assert.equal(vo2Points([{ day: "2026-12-28", value: 41.8 }], log, null).length, 1);
});

console.log("Body Battery");
await ok("first day: a week is shown, gaps are empty and never zero", () => {
  const s = batterySeries([{ day: "2026-12-28", battery_high: 97, battery_low: 34 }], [{ day: "2026-12-27", readiness: 89 }], "2026-12-28");
  assert.equal(s.length, 7);
  assert.deepEqual([s[0].day, s[0].battery, s[0].readiness], ["2026-12-22", null, null]);
  assert.deepEqual([s[5].battery, s[5].readiness], [null, 89]);
  assert.deepEqual(s[6].battery, [34, 97]);
});
await ok("never more than 30 days, also over a clock change", () => {
  const days = Array.from({ length: 60 }, (_, i) => ({ day: new Date(Date.UTC(2027, 1, 20 + i)).toISOString().slice(0, 10), battery_high: 90, battery_low: 20 }));
  const s = batterySeries(days, [], days[59].day);
  assert.equal(s.length, 30); assert.equal(new Set(s.map((d) => d.day)).size, 30); assert.ok(s.every((d) => d.battery));
});

console.log("minutes per zone");
const run = (d, sport = "running") => ({ day: d, sport, zone1_seconds: 47, zone2_seconds: 393, zone3_seconds: 1670, zone4_seconds: 590, zone5_seconds: 28 });
await ok("John's first run gives its week", () => {
  assert.deepEqual(weeklyZoneMinutes([run("2026-12-28")], "2026-12-28"),
    [{ week: "2026-12-28", label: "28 Dec", Z1: 1, Z2: 7, Z3: 28, Z4: 10, Z5: 0, total: 45 }]);
});
await ok("strength and yoga add nothing; an empty week between is zero; Sunday belongs to its week", () => {
  const r = weeklyZoneMinutes([run("2026-12-28"), run("2027-01-03"), run("2027-01-05", "strength_training"), run("2027-01-12")], "2027-01-12");
  assert.deepEqual(r.map((x) => [x.week, x.total]), [["2026-12-28", 91], ["2027-01-04", 0], ["2027-01-11", 45]]);
  assert.deepEqual(weeklyZoneMinutes([run("2027-01-05", "yoga")], "2027-01-06"), []);
});
await ok("at most twelve weeks", () => {
  const r = weeklyZoneMinutes([run("2026-12-28"), run("2027-05-03")], "2027-05-05");
  assert.equal(r.length, 12); assert.equal(r[11].week, "2027-05-03");
});

console.log("loading");
const src = fs.readFileSync(new URL("./src/core/wearables.js", import.meta.url), "utf8")
  .replace(/^import .*supabase\.js";\n/m, "const getClient = () => globalThis.__c, isConfigured = () => true;\n")
  .replace(/^import .*config\.jsx";\n/m, "const SUPABASE_URL = '', SUPABASE_PUBLISHABLE_KEY = '';\n")
  .replace('from "./cardio.js"', `from "${new URL("./src/core/cardio.js", import.meta.url)}"`);
const { loadGarminData } = await import("data:text/javascript;base64," + Buffer.from(src).toString("base64"));
const client = (tables, seen) => ({ from: (t) => {
  const q = { select: () => q, gte: () => q, order: () => q, eq: (k, v) => { seen.push([t, k, v]); return q; },
    then: (res) => res(tables[t] === "error" ? { data: null, error: { message: "x" } } : { data: tables[t] || [], error: null }) };
  return q;
} });
await ok("a person without Garmin costs one query, naming that person", async () => {
  const seen = []; globalThis.__c = client({}, seen);
  assert.equal((await loadGarminData("me")).on, false);
  assert.deepEqual(seen, [["garmin_sync_state", "user_id", "me"]]);
  assert.equal(await loadGarminData(null), null);
});
await ok("every read names the person; one failed read keeps what was shown", async () => {
  const seen = []; globalThis.__c = client({ garmin_sync_state: [{}], garmin_zones: Z }, seen);
  const g = await loadGarminData("me");
  assert.equal(g.on, true); assert.equal(g.zones.length, 2);
  assert.equal(seen.length, 5); assert.ok(seen.every(([, k, v]) => k === "user_id" && v === "me"));
  globalThis.__c = client({ garmin_sync_state: [{}], garmin_days: "error" }, []);
  assert.equal(await loadGarminData("me"), null);
});

console.log(`\n${pass} ok, ${fail} failed`);
process.exit(fail ? 1 : 0);
