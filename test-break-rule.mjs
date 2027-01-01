// test-break-rule.mjs — sessions pause by a daily score (Coach-PTapp
// briefs/break-rule.md). Run: node test-break-rule.mjs  — MUST end "0 failed".
// The same file in all five repos. Made-up programme, made-up scores only.
//
//   1. the cases John decided on 1 Jan 2027
//   2. buildSections / countableTasks / buildHistoryRows with a rule
//   3. nothing changes for a programme without one
//   4. the schema's errors
import assert from "assert";
import fs from "fs";
import os from "os";
import path from "path";
import { execFileSync } from "child_process";
import { pathToFileURL } from "url";
import { breakState, breakStates, shownBreak } from "./src/core/break-rule.js";
import { buildSections, buildHistoryRows, breakStatesFor, countableTasks, isTaskDone, dateKey } from "./src/core/engine.js";
import { validate } from "./src/core/program-schema.js";

let passed = 0, failed = 0;
const ok = (name, fn) => {
  try { fn(); passed += 1; } catch (e) { failed += 1; console.log("FAIL", name, "—", e.message.split("\n").slice(0, 6).join(" ")); }
};
const clone = (o) => JSON.parse(JSON.stringify(o));
const J = (d) => "2027-01-" + d;
const at = (key) => { const [y, m, d] = key.split("-").map(Number); return new Date(y, m - 1, d); };

/* ------------------------------ 1. the cases ------------------------------ */

const rule = { scaleId: "s", breakAt: 4, cautionAt: 3, releaseAt: 2, minDays: 3, flag: { id: "s-flag" }, test: { id: "s-test" } };
const isLeg = (id) => id === "leg";
const rec = (v) => {
  const [score, ...words] = String(v).split(" ");
  const r = { choices: {} };
  if (score !== "-") r.scales = { s: Number(score) };
  if (words.includes("leg")) r.loads = { leg: [{ w: 1, r: 5 }] };
  if (words.includes("swap")) r.loads = { "leg::pull-up": [{ w: 0, r: 5 }] };
  if (words.includes("button")) r.choices["s-test"] = "treadmill";
  if (words.includes("yes")) r.choices["s-flag"] = "yes";
  return r;
};
const logOf = (days) => Object.fromEntries(Object.entries(days).map(([d, v]) => [J(d), rec(v)]));
const CASES = [
  ["4 then no scores stays closed", { "01": 4 }, { "01": "break", "04": "break", 20: "break" }],
  ["4, 2 the next day: not before day 3", { "01": 4, "02": 2 }, { "02": "break", "03": "break", "04": "ease" }],
  ["4, 2, 3: the 3 keeps it closed", { "01": 4, "02": 2, "03": 3 }, { "04": "break", "09": "break" }],
  ["a 3 after three days releases nothing", { "01": 4, "04": 3, "05": 3 }, { "04": "break", "05": "break" }],
  ["a late 2 releases that day", { "01": 4, "04": 3, "06": 2 }, { "05": "break", "06": "ease" }],
  ["a new 4 restarts the three days", { "01": 4, "03": 4, "04": 2 }, { "04": "break", "05": "break", "06": "ease" }],
  ["a 1 releases like a 2", { "01": 4, "05": 1 }, { "05": "ease" }],
  ["leg workout, then a 2 the next day opens all", { "01": 4, "04": 2, "05": "2 leg", "06": 2 }, { "04": "ease", "05": "ease", "06": "none" }],
  ["the button counts as the first step", { "01": 4, "04": "2 button", "05": 1 }, { "04": "ease", "05": "none" }],
  ["first step, then no score: still waiting", { "01": 4, "04": "2 leg", "05": "-" }, { "05": "ease", 12: "ease" }],
  ["first step, next day 3, later 2", { "01": 4, "04": "2 leg", "05": 3, "06": 2 }, { "05": "ease", "06": "none" }],
  ["first step, next day 4: a new break", { "01": 4, "04": "2 leg", "05": 4 }, { "05": "break" }],
  ["a leg set during the break is not the first step", { "01": 4, "02": "2 leg", "04": 2, "05": 2 }, { "04": "ease", "05": "ease" }],
  ["an upper-body swap is not the first step", { "01": 4, "04": "2 swap", "05": 2 }, { "05": "ease" }],
  ["3 without a break: caution until a 2", { "01": 3, "02": "-", "03": 2 }, { "01": "caution", "02": "caution", "03": "none" }],
  ["3 then 4", { "01": 3, "02": 4 }, { "02": "break" }],
  ["3 with a yes counts as 4", { "01": "3 yes" }, { "01": "break", "03": "break" }],
  ["2 with a yes does not", { "01": "2 yes" }, { "01": "none" }],
  ["4, 2, then a 3 on the first possible day releases nothing", { "01": 4, "02": 2, "04": 3 }, { "03": "break", "04": "break", "06": "break" }],
  ["4, 2, then a day without a score opens on time", { "01": 4, "02": 2, "04": "-" }, { "04": "ease" }],
  ["no logs at all", {}, { "01": "none" }],
];
for (const [name, days, want] of CASES) {
  ok(name, () => {
    const log = logOf(days), keys = Object.keys(want);
    assert.equal(keys.map((d) => breakState(rule, log, J(d), isLeg).phase).join(), keys.map((d) => want[d]).join());
  });
}
ok("one pass over many days gives what each day gives alone", () => {
  const all = Array.from({ length: 28 }, (_, i) => J(String(i + 1).padStart(2, "0")));
  for (const [name, days] of CASES) {
    const log = logOf(days), many = breakStates(rule, log, [...all].reverse(), isLeg);
    for (const d of all) assert.deepStrictEqual(many[d], breakState(rule, log, d, isLeg), `${name}, ${d}`);
  }
});
ok("a day to come shows a break only before the earliest release date", () => {
  const log = logOf({ "01": 4 });
  const shown = (d, l = log) => shownBreak(breakState(rule, l, J(d), isLeg), J(d), J("01")).phase;
  assert.deepStrictEqual(["01", "03", "04", "09"].map((d) => shown(d)), ["break", "break", "none", "none"]);
  assert.equal(shown("02", logOf({ "01": 3 })), "none", "caution is not projected");
  assert.equal(shownBreak(breakState(rule, log, J("09"), isLeg), J("09"), J("09")).phase, "break", "the same day, once it is today");
});

/* ---------------------- 2. a programme with the rule ---------------------- */

const ex = (id, pattern) => ({ id, name: "Exercise " + id, presc: "3x8", sets: 3, ...(pattern ? { pattern } : {}) });
const run = (id) => ({
  cat: "run", label: "Run " + id,
  exercises: [{ id, name: "Run", presc: "" }, { id: id + "-min", name: "Duration", type: "number", unit: "min", presc: "" }],
  cardio: { durationTaskId: id + "-min" },
});
const opts = (blocks) => [...Object.keys(blocks).map((value) => ({ value, label: value })), { value: null, label: "None" }];
function programme(withRule) {
  const blocks = {
    strength: { a: { label: "Workout A", exercises: [ex("leg", "squat"), ex("calf", "calf"), ex("press", "push")] } },
    run: { easy: run("run-easy") },
    cardio: { zone2: run("z2"), hard: run("hard") },
  };
  const day = { strength: "a", run: "easy", cardio: "hard" };
  const week = { 0: day, 1: day, 2: day, 3: { run: "easy", cardio: "zone2" }, 4: day, 5: day, 6: {} };
  return {
    id: "made-up", clientName: "Made Up", slots: ["strength", "run", "cardio"], blocks,
    slotMeta: Object.fromEntries(["strength", "run", "cardio"].map((s) => [s, { label: s[0].toUpperCase() + s.slice(1), color: "#112233" }])),
    slotOptions: Object.fromEntries(Object.entries(blocks).map(([s, b]) => [s, opts(b)])),
    schedule: { A: week, B: week },
    tracking: { scales: [{ id: "s", label: "Score", max: 5 }] },
    daily: [{ key: "check", cat: "check", title: "Checks", tasks: [
      { id: "s", name: "Score", type: "scale", scale: [1, 2, 3, 4, 5], presc: "1 to 5" }, { id: "water", name: "Water", presc: "2 L" }] }],
    ...(withRule ? { breakRule: {
      scaleId: "s", breakAt: 4, cautionAt: 3, releaseAt: 2, minDays: 3,
      breakSlots: ["run"], breakBlocks: ["cardio/hard"], patterns: ["squat", "calf"], lastSlots: ["run"], lastBlocks: [],
      flag: { id: "s-flag", label: "Extra question?", advice: "Some advice." },
      test: { id: "s-test", label: "First step done", options: [{ label: "Workout", value: "legs" }] },
      notes: { break: { "cardio/zone2": "Easy only." }, caution: {}, ease: { "run/easy": "Short." } }, title: "Break",
    } } : {}),
  };
}
const P = programme(true), PLAIN = programme(false);
const secs = (phase, record, p = P, day = J("04"), extra) => buildSections(at(day), { weekType: "A", breakPhase: phase, record, ...extra }, p); // 4 Jan 2027 is a Monday
const sec = (list, key) => list.find((s) => s.key === key);
const ids = (list) => countableTasks(list).map((t) => t.id).join();

ok("the made-up programme is valid, rule included", () => {
  const r = validate(P);
  assert.deepStrictEqual([r.errors, r.warnings], [[], []]);
});
ok("break: the covered slot, block and patterns are paused, nothing else", () => {
  const s = secs("break", null);
  assert.equal(sec(s, "run").paused, true);
  assert.equal(sec(s, "cardio").paused, true);
  assert.equal(sec(s, "strength").paused, undefined);
  assert.deepStrictEqual(sec(s, "strength").tasks.map((t) => Boolean(t.paused)), [true, true, false]);
  assert.equal(ids(s), "press,s,water");
});
ok("ease and caution pause only the last slots", () => {
  for (const phase of ["ease", "caution"]) {
    const s = secs(phase, null);
    assert.equal(sec(s, "run").paused, true, phase);
    assert.equal(ids(s), "leg,calf,press,hard,s,water", phase);
  }
});
ok("a note shows on its session, paused or not, in its own phase only", () => {
  const wed = J("06");
  assert.equal(sec(secs("break", null, P, wed), "cardio").breakNote, "Easy only.");
  assert.equal(sec(secs("break", null, P, wed), "cardio").paused, undefined);
  assert.equal(sec(secs("ease", null, P, wed), "cardio").breakNote, undefined);
  assert.equal(sec(secs("ease", null), "run").breakNote, "Short.");
});
ok("done anyway or swapped, it is not paused", () => {
  const s = secs("break", { done: { leg: true }, subs: { calf: { name: "Pull-up" } }, numbers: { "run-easy-min": 20 } });
  assert.deepStrictEqual(sec(s, "strength").tasks.map((t) => Boolean(t.paused)), [false, false, false]);
  assert.equal(sec(s, "run").paused, undefined, "a logged duration is a done run");
  assert.equal(ids(s), "leg,calf,press,run-easy,s,water");
});
ok("a section with every exercise paused is paused itself", () => {
  const p = clone(P);
  p.blocks.strength.a.exercises.pop();
  assert.equal(sec(secs("break", null, p), "strength").paused, true);
});
ok("extras and daily sections are never paused", () => {
  const p = clone(P);
  p.daily[0].tasks[1].pattern = "squat";
  const s = secs("break", null, p, J("04"), { overrides: { [J("04")]: { activities: [{ id: "1", name: "Run" }] } } });
  assert.ok(!sec(s, "activity").paused && !sec(s, "activity").tasks[0].paused);
  assert.ok(!sec(s, "check").paused && sec(s, "check").tasks.every((t) => !t.paused));
});

const rowsOf = (log, p = P, o) => Object.fromEntries(buildHistoryRows(log, {}, p, o).map((r) => [r.date, r]));
const score = (v, more) => ({ scales: { s: v }, done: {}, ...more });
ok("history: a paused exercise leaves the percentage alone; done or swapped it counts once", () => {
  const day = J("04"), rest = { press: true, water: true };
  const r = (more) => { const x = rowsOf({ [day]: score(4, more) })[day]; return [x.doneCount, x.total]; };
  assert.deepStrictEqual(r({ done: rest }), [3, 3]);
  assert.deepStrictEqual(r({ done: { ...rest, leg: true } }), [4, 4]);
  assert.deepStrictEqual(r({ done: rest, subs: { leg: { name: "Pull-up" } } }), [4, 4]);
});
ok("history: a paused session leaves no empty category behind", () => {
  const x = rowsOf({ [J("04")]: score(4) })[J("04")];
  assert.equal(x.byCat.run, undefined);
  assert.deepStrictEqual(x.byCat.strength, { total: 1, done: 0 });
});
ok("history agrees with what the day itself shows", () => {
  const log = { [J("04")]: score(4, { done: { press: true } }), [J("05")]: score(2), [J("07")]: score(2, { done: { leg: true }, loads: { leg: [{ w: 1, r: 5 }] } }), [J("08")]: score(1) };
  const rows = rowsOf(log);
  for (const d of Object.keys(log)) {
    const phase = breakStatesFor([d], log, P)[d].phase;
    const list = countableTasks(buildSections(at(d), { weekType: rows[d].weekType || "A", breakPhase: phase, record: log[d] }, P));
    assert.deepStrictEqual([rows[d].doneCount, rows[d].total], [list.filter((t) => isTaskDone(t, log[d])).length, list.length], d);
  }
  assert.equal(breakStatesFor([J("08")], log, P)[J("08")].phase, "none", "a logged rule exercise was the first step");
});
ok("correcting a 4 to a 2 restores the day, and the days after it", () => {
  const log = (v) => ({ [J("04")]: score(v), [J("05")]: { done: { water: true } } });
  const count = (l, p) => { const r = rowsOf(l, p); return Object.keys(r).map((d) => r[d].total); };
  assert.notDeepStrictEqual(count(log(4)), count(log(4), PLAIN));
  assert.deepStrictEqual(buildHistoryRows(log(2), {}, P), buildHistoryRows(log(2), {}, PLAIN));
});
{
  const SWITCH = J("06");
  const NEXT = clone(P);
  const resolver = (d) => (dateKey(d) < SWITCH ? P : NEXT);
  const log = { [J("05")]: score(4), [J("07")]: { done: {} } };
  ok("a break that started under the previous version still holds", () => {
    assert.equal(rowsOf(log, resolver)[J("07")].total, rowsOf({ [J("07")]: score(4) }, P)[J("07")].total);
  });
  ok("…also when only the new version's days are handed over, with scoreLog", () => {
    const part = { [J("07")]: log[J("07")] };
    assert.deepStrictEqual(buildHistoryRows(part, {}, NEXT, { scoreLog: log })[0], buildHistoryRows(log, {}, resolver)[1]);
    assert.ok(buildHistoryRows(part, {}, NEXT)[0].total > buildHistoryRows(part, {}, NEXT, { scoreLog: log })[0].total, "without scoreLog the break is lost");
  });
  ok("days before the version that carries the rule keep their old percentage", () => {
    const mixed = (d) => (dateKey(d) < SWITCH ? PLAIN : P);
    const l = { [J("04")]: score(4), [J("05")]: score(4, { done: { water: true } }), [J("07")]: { done: {} } };
    const now = buildHistoryRows(l, {}, mixed), before = buildHistoryRows(l, {}, PLAIN);
    assert.deepStrictEqual(now.slice(0, 2), before.slice(0, 2));
    assert.ok(now[2].total < before[2].total, "the earlier 4 counts from the first day the rule is in force");
  });
  ok("a first step is looked up in the programme of the day it was logged", () => {
    const OLD = clone(P);
    NEXT.blocks.strength.a.exercises[0].id = "leg-2";
    const l = { [J("01")]: score(4), [J("05")]: score(2, { loads: { leg: [{ w: 1, r: 5 }] } }), [J("07")]: score(2) };
    assert.equal(breakStatesFor([J("07")], l, (d) => (dateKey(d) < SWITCH ? OLD : NEXT))[J("07")].phase, "none");
  });
}

/* ------------------- 3. a programme without the rule ---------------------- */

// The engine as it was on main before the rule (5.13.0-beta1), from git by its
// content id, which is the same in all five repos.
const BEFORE = "eacd34dcded538f5ef04b9cff2114f23f1b40490";
let old = null;
try {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "break-rule-"));
  fs.writeFileSync(path.join(dir, "package.json"), '{"type":"module"}');
  fs.writeFileSync(path.join(dir, "engine.js"), execFileSync("git", ["cat-file", "blob", BEFORE], { stdio: ["ignore", "pipe", "ignore"] }));
  fs.copyFileSync("src/core/dates.js", path.join(dir, "dates.js"));
  old = await import(pathToFileURL(path.join(dir, "engine.js")).href);
  fs.rmSync(dir, { recursive: true, force: true });
} catch { console.log("NOTE: the engine before the rule is not in this clone's history; the comparison with it is left out."); }

const programmes = [["made-up", PLAIN]];
const compiled = fs.readdirSync("src/core").find((f) => /^program-(juha|henna|joonatan|ville)\.js$/.test(f));
if (compiled) programmes.push([compiled, (await import("./src/core/" + compiled)).PROGRAM]);
if (fs.existsSync("fixtures/programs.json")) {
  for (const r of JSON.parse(fs.readFileSync("fixtures/programs.json", "utf8"))) programmes.push([r.id, r.definition]);
}
for (const [name, def] of old ? programmes : []) {
  ok(`${name}: same sections and history as before the rule`, () => {
    const { breakRule, ...p } = def;
    const log = {}, scaleIds = (p.tracking.scales || []).map((x) => (typeof x === "string" ? x : x.id));
    for (let i = 0; i < 120; i++) {
      const d = new Date(2026, 8, 1 + i), o = { weekType: i % 14 < 7 ? "A" : "B" };
      const plain = old.buildSections(d, o, p);
      const r = { done: {}, scales: Object.fromEntries(scaleIds.map((id) => [id, 1 + (i % 5)])), numbers: {}, weekType: o.weekType };
      old.countableTasks(plain).forEach((t, n) => { if ((i + n) % 3) r.done[t.id] = true; });
      log[dateKey(d)] = r;
      for (const phase of [undefined, "none", "break", "ease", "caution"]) {
        assert.deepStrictEqual(buildSections(d, { ...o, record: r, breakPhase: phase }, p), old.buildSections(d, { ...o, record: r }, p), `${dateKey(d)} ${phase}`);
      }
      assert.deepStrictEqual(countableTasks(plain), old.countableTasks(plain));
    }
    assert.deepStrictEqual(buildHistoryRows(log, {}, p), old.buildHistoryRows(log, {}, p));
    assert.deepStrictEqual(buildHistoryRows(log, {}, () => p, { scoreLog: log }), old.buildHistoryRows(log, {}, () => p));
  });
}

/* ------------------------------ 4. the schema ----------------------------- */

const errs = (patch) => { const p = clone(P); Object.assign(p.breakRule, patch); return validate(clone(p)).errors; };
const one = (name, patch, re) => ok("schema: " + name, () => {
  const e = errs(patch);
  assert.equal(e.length, 1, JSON.stringify(e));
  assert.match(e[0], re);
});
for (const bad of [null, [], "x", 4]) {
  ok(`schema: a rule that is ${JSON.stringify(bad)}`, () => assert.deepStrictEqual(validate({ ...clone(P), breakRule: bad }).errors, ["breakRule must be an object"]));
}
one("the scale is not a daily scale", { scaleId: "water" }, /scaleId "water" is not a daily task of type "scale"/);
one("numbers out of order", { cautionAt: 4 }, /releaseAt < cautionAt < breakAt/);
one("a number that is not whole", { releaseAt: 1.5 }, /whole numbers/);
one("no days", { minDays: 0 }, /minDays/);
one("an unknown slot", { breakSlots: ["swim"] }, /breakSlots names "swim"/);
one("an unknown last slot", { lastSlots: ["swim"] }, /lastSlots names "swim"/);
one("an unknown block", { breakBlocks: ["cardio/gone"] }, /breakBlocks names "cardio\/gone"/);
one("a block without its slot", { lastBlocks: ["hard"] }, /lastBlocks names "hard"/);
one("a note on an unknown block", { notes: { break: { "run/gone": "x" } } }, /notes\.break names "run\/gone"/);
one("patterns that are not strings", { patterns: [1] }, /patterns must be an array of strings/);
one("a question without a label", { flag: { id: "f" } }, /flag must have an id and a label/);
one("a first step without an id", { test: { label: "x" } }, /test must have an id and a label/);
one("a question id used elsewhere", { flag: { id: "water", label: "x" } }, /flag\.id "water" is already used/);
one("question and first step share an id", { test: { id: "s-flag", label: "x" } }, /test\.id "s-flag" is already used/);
one("an option without a value", { test: { id: "s-test", label: "x", options: [{ label: "y" }] } }, /options\[0\]/);
ok("schema: the lists, the notes and the title may be left out", () => {
  const p = clone(P);
  for (const k of ["breakSlots", "breakBlocks", "patterns", "lastSlots", "lastBlocks", "flag", "test", "notes", "title"]) delete p.breakRule[k];
  assert.deepStrictEqual(validate(p).errors, []);
  assert.equal(ids(secs("break", null, p)), ids(secs("none", null, p)));
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
