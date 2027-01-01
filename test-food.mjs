// test-food.mjs — calories, protein, fat and carbs fill in from MyFitnessPal.
// Run: node test-food.mjs        (no network; the app runs in a fake browser)
//
// What must hold, whatever arrives:
//   - a number the client typed is never changed;
//   - a number the app filled in grows with the next meal;
//   - clearing a field gives it back to the meals;
//   - nothing is written before this session's first successful merge, or a fresh
//     device would replace the real cloud day (same gate as the steps auto-tick);
//   - a person without meals sees no change at all.
// All amounts here are invented. Byte-identical in all four client repos.
import { JSDOM } from "jsdom";
import fs from "fs";
import { readdirSync } from "node:fs";
import { execSync } from "child_process";
import assert from "node:assert/strict";

let pass = 0, fail = 0;
const ok = (name, fn) => {
  try { if (fn() === false) throw new Error("condition is false"); pass++; console.log(`  ok   ${name}`); }
  catch (err) { fail++; console.log(`  FAIL ${name}\n       ${String(err.message).split("\n").slice(0, 8).join("\n       ")}`); }
};
const done = () => { console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0); };
process.on("uncaughtException", (e) => { console.log("FAIL (crash): " + e.message); fail++; done(); });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const clone = (o) => JSON.parse(JSON.stringify(o));

const { FOOD_TASKS, foodByDay, foodFills, withFills, withoutMark, isFilled, foodLabel } = await import("./src/core/food.js");
const { dateKey } = await import("./src/core/engine.js");
const { validate } = await import("./src/core/program-schema.js");
const { CONSENT_VERSION } = await import("./src/core/consent.js");

const UID = "00000000-0000-4000-8000-0000000000aa";
const OTHER = "00000000-0000-4000-8000-0000000000bb";
const meal = (day, kcal, p, f, c, over = {}) => ({ user_id: UID, day, kcal, protein_g: p, fat_g: f, carbs_g: c, received_at: new Date().toISOString(), ...over });

/* ------------------------------- 1. the rules ------------------------------ */
console.log("--- 1. the rules ---");
const D = "2027-01-05";
ok("meals are added up per day, in whole numbers", () =>
  assert.deepEqual(foodByDay([meal(D, 400.4, 20.3, 10, 50), meal(D, 500.3, 30.3, 10.6, 40), meal("2027-01-04", 100, 1, 2, 3)], UID), {
    [D]: { meals: 2, numbers: { "nut-cal": 901, "nut-pro": 51, "nut-fat": 21, "nut-carb": 90 } },
    "2027-01-04": { meals: 1, numbers: { "nut-cal": 100, "nut-pro": 1, "nut-fat": 2, "nut-carb": 3 } },
  }));
ok("rounding happens once, after adding", () => assert.equal(foodByDay([meal(D, 0.4, 0, 0, 0), meal(D, 0.4, 0, 0, 0), meal(D, 0.4, 0, 0, 0)], UID)[D].numbers["nut-cal"], 1));
ok("an amount no meal has is left out, never 0", () => assert.deepEqual(foodByDay([meal(D, 400, null, undefined, 10)], UID)[D].numbers, { "nut-cal": 400, "nut-carb": 10 }));
ok("a real 0 counts", () => assert.equal(foodByDay([meal(D, 400, 0, 1, 1)], UID)[D].numbers["nut-pro"], 0));
ok("another person's meals are ignored", () => assert.deepEqual(foodByDay([meal(D, 400, 1, 1, 1, { user_id: OTHER })], UID), {}));
ok("no rows: nothing, for every kind of nothing", () => {
  for (const none of [[], null, undefined]) { assert.deepEqual(foodByDay(none, UID), {}); assert.equal(foodLabel(none), null); }
  assert.deepEqual(foodFills({ numbers: { "nut-cal": 5 } }, undefined), {});
});

const food = { meals: 2, numbers: { "nut-cal": 900, "nut-pro": 50 } };
ok("an empty field is filled, and marked", () => {
  const rec = withFills({ done: { a: true }, notes: "x", numbers: { w: 70 } }, foodFills({ numbers: { w: 70 } }, food));
  assert.deepEqual(rec, { done: { a: true }, notes: "x", numbers: { w: 70, "nut-cal": 900, "nut-pro": 50 }, filled: { "nut-cal": 900, "nut-pro": 50 } });
  assert.ok(isFilled(rec, "nut-cal") && !isFilled(rec, "w"));
});
ok("a day with no record at all is filled", () => assert.deepEqual(withFills(null, foodFills(null, food)).done, {}));
ok("a typed number is never changed", () => assert.deepEqual(foodFills({ numbers: { "nut-cal": 2000, "nut-pro": 0 } }, food), {}));
ok("a filled number follows the next meal; filling again does nothing", () => {
  const rec = { numbers: { "nut-cal": 400, "nut-pro": 50 }, filled: { "nut-cal": 400, "nut-pro": 50 } };
  const f = foodFills(rec, food);
  assert.deepEqual(f, { "nut-cal": 900 });
  assert.deepEqual(foodFills(withFills(rec, f), food), {});
});
ok("a filled number also goes down when a meal is removed", () =>
  assert.deepEqual(foodFills({ numbers: { "nut-cal": 1200 }, filled: { "nut-cal": 1200 } }, { numbers: { "nut-cal": 900 } }), { "nut-cal": 900 }));
ok("a filled number the client changed is theirs", () =>
  assert.deepEqual(foodFills({ numbers: { "nut-cal": 1000 }, filled: { "nut-cal": 400 } }, { numbers: { "nut-cal": 900 } }), {}));
ok("changing a field removes its mark only, and an empty list of marks goes too", () => {
  const rec = { numbers: { "nut-cal": 1000, "nut-pro": 50 }, filled: { "nut-cal": 400, "nut-pro": 50 } };
  assert.deepEqual(withoutMark(rec, "nut-cal").filled, { "nut-pro": 50 });
  assert.ok(!("filled" in withoutMark(withoutMark(rec, "nut-cal"), "nut-pro")));
  const plain = { numbers: { w: 1 } };
  assert.equal(withoutMark(plain, "w"), plain);
});
ok("Settings: quiet for two days is a warning", () => {
  const now = Date.parse("2027-01-05T20:00:00Z");
  const at = (h) => [meal(D, 1, 1, 1, 1, { received_at: new Date(now - h * 3600000).toISOString() })];
  assert.equal(foodLabel(at(47), now).warn, false);
  assert.match(foodLabel(at(47), now).text, /^last received /);
  assert.equal(foodLabel(at(49), now).warn, true);
});

/* -------------------------------- 2. the app ------------------------------- */
console.log("--- 2. the real app, network stubbed ---");
const programFiles = readdirSync("src/core").filter((f) => /^program-.*\.js$/.test(f) && f !== "program-schema.js" && f !== "program-view.jsx");
if (programFiles.length !== 1) { console.log(`EXPECTED one src/core/program-*.js, found: ${programFiles.join(", ")}`); process.exit(1); }
const COMPILED = clone((await import(`./src/core/${programFiles[0]}`)).default);
console.log(`  (client: ${programFiles[0].replace(/^program-|\.js$/g, "")})`);

// One programme with the four fields, one without, whoever's repo this runs in.
const hasFood = (t) => t && t.id in FOOD_TASKS;
const without = clone(COMPILED);
without.daily = (without.daily || []).filter((s) => !(s.tasks || []).some(hasFood) && !Object.values(s.byDayType || {}).some((v) => (v.tasks || []).some(hasFood)));
if (without.tracking?.numbers) without.tracking.numbers = without.tracking.numbers.filter((n) => !hasFood(n));
delete without.programView;
const withFood = clone(without);
withFood.daily.push({ key: "nutrition", cat: "nutrition", title: "Nutrition", tasks: [
  { id: "nut-cal", type: "number", unit: "kcal", name: "Calories", target: 2000, direction: "under", presc: "< 2000 kcal" },
  { id: "nut-pro", type: "number", unit: "g", name: "Protein", target: 100, direction: "over", presc: "> 100 g" },
  { id: "nut-fat", type: "number", unit: "g", name: "Fat", target: 70, direction: "under", presc: "< 70 g" },
  { id: "nut-carb", type: "number", unit: "g", name: "Carbs", target: 200, direction: "under", presc: "< 200 g" },
] });
ok("the test programme is valid", () => { const v = validate(withFood); assert.ok(v.ok, v.errors.join("; ")); });

const prefix = (fs.readFileSync("src/config.jsx", "utf8").match(/STORAGE_PREFIX\s*=\s*"([^"]+)"/) || [])[1];
const BUNDLE = "/tmp/test-food-bundle.js";
execSync(`npx esbuild src/entry.jsx --bundle --outfile=${BUNDLE} --loader:.jsx=jsx --log-level=error`);
const bundle = fs.readFileSync(BUNDLE, "utf8");

const today = new Date();
const K = (n) => { const d = new Date(today); d.setDate(d.getDate() - n); return dateKey(d); };
const jwt = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const exp = Math.floor(Date.now() / 1000) + 7200;
const session = {
  access_token: `x.${jwt({ sub: UID, exp, email: "t@example.com", role: "authenticated" })}.y`,
  token_type: "bearer", expires_in: 7200, expires_at: exp, refresh_token: "r1",
  user: { id: UID, email: "t@example.com", aud: "authenticated", role: "authenticated" },
};
const programRows = [
  { id: "v-old", assigned_to: UID, effective_from: "-infinity", name: "old", definition: without },
  { id: "v-food", assigned_to: UID, effective_from: K(4), name: "food", definition: withFood },
];
const consentRows = ["C1", "C2"].map((code) => ({
  id: `consent-${code}`, user_id: UID, code, text_version: CONSENT_VERSION, language: "en",
  given_at: new Date().toISOString(), ended_at: null, end_reason: null,
}));
const cloudLog = () => ({
  [K(0)]: { done: { "cloud-tick": true }, notes: "From the other phone", numbers: { "nut-pro": 77 } },
  [K(1)]: { done: {}, numbers: { "nut-cal": 2500, "nut-pro": 120, "nut-fat": 80, "nut-carb": 250 } },
});
const mealRows = () => [
  meal(K(0), 400, 30, 10, 45), meal(K(0), 600, 40, 20, 60),
  meal(K(0), 9999, 999, 999, 999, { user_id: OTHER }),
  meal(K(1), 2100, 90, 60, 200),
  meal(K(3), 1800, 95, 55, 180),
  meal(K(5), 1700, 90, 50, 170),   // that day's programme has no food fields
  meal(K(9), 1600, 80, 45, 160),   // too long ago
];

async function boot({ meals, pullFails = false, foodFails = false }) {
  const dom = new JSDOM(`<!DOCTYPE html><div id="root"></div>`, {
    url: "https://yellowg-dev.github.io/Test-PTapp/", runScripts: "outside-only", pretendToBeVisual: true,
  });
  const w = dom.window;
  const server = { meals, foodFails, calls: [] };
  const cloud = cloudLog();
  w.fetch = async (url, opt = {}) => {
    const u = String(url), method = (opt.method || "GET").toUpperCase();
    server.calls.push({ u, method, body: opt.body ? String(opt.body) : null });
    let status = 200, json = [];
    if (u.includes("/rest/v1/day_logs") && method === "GET") {
      if (pullFails) { status = 500; json = { message: "stubbed failure", code: "XX000" }; }
      else json = Object.entries(cloud).map(([d, payload]) => ({ day: d, payload }));
    } else if (u.includes("/rest/v1/user_settings")) json = pullFails ? [] : null;
    else if (u.includes("/rest/v1/consents")) json = consentRows;
    else if (u.includes("/rest/v1/nutrition_records")) {
      if (server.foodFails) { status = 500; json = { message: "stubbed failure" }; } else json = server.meals;
    } else if (u.includes("/functions/v1/")) json = { ok: true };
    const text = JSON.stringify(json);
    return { ok: status < 300, status, statusText: "", headers: { get: (h) => (/content-type/i.test(h) ? "application/json" : null) }, json: async () => json, text: async () => text };
  };
  w.localStorage.setItem(prefix + "auth", JSON.stringify(session));
  w.localStorage.setItem(prefix + "programsV2", JSON.stringify({ rows: programRows, fetchedAt: new Date().toISOString(), userId: UID }));
  w.eval(bundle);
  await wait(3800); // past the 2.5 s upload debounce
  const log = () => JSON.parse(w.localStorage.getItem(prefix + "log") || "{}");
  const field = (name) => [...w.document.querySelectorAll("input")].find((i) => (i.getAttribute("aria-label") || "").startsWith(name + ","));
  const type = async (name, text) => {
    const el = field(name);
    el.focus();
    if (text !== undefined) {
      Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, "value").set.call(el, text);
      el.dispatchEvent(new w.Event("input", { bubbles: true }));
      await wait(30);
    }
    return el;
  };
  const leave = async (name) => { field(name).blur(); await wait(150); };
  // Back to the app, eleven minutes later.
  const comeBack = async () => {
    w.eval("{ const n = Date.now; Date.now = () => n() + 11 * 60 * 1000; }");
    w.document.dispatchEvent(new w.Event("visibilitychange"));
    await wait(400);
  };
  return { w, server, log, field, type, leave, comeBack, text: () => w.document.body.textContent, close: () => w.close(),
    uploads: () => server.calls.filter((c) => c.u.includes("/rest/v1/day_logs") && c.method === "POST").map((c) => c.body).join("\n") };
}

{
  const a = await boot({ meals: mealRows(), pullFails: true });
  ok("before the first merge: the meals were read", () => a.server.calls.some((c) => c.u.includes("/rest/v1/nutrition_records")));
  ok("before the first merge: nothing is written or uploaded", () => { assert.deepEqual(a.log(), {}); assert.equal(a.uploads(), ""); });
  a.close();
}
{
  const a = await boot({ meals: mealRows() });
  const q = a.server.calls.find((c) => c.u.includes("/rest/v1/nutrition_records")).u;
  ok("the query names the person", () => assert.ok(q.includes(`user_id=eq.${UID}`), q));
  let l = a.log();
  ok("today: empty fields are filled, the typed protein stays", () =>
    assert.deepEqual(l[K(0)].numbers, { "nut-pro": 77, "nut-cal": 1000, "nut-fat": 30, "nut-carb": 105 }));
  ok("today: the rest of the cloud day survives", () => { assert.equal(l[K(0)].notes, "From the other phone"); assert.equal(l[K(0)].done["cloud-tick"], true); });
  ok("a fully typed day is exactly as it was", () => assert.deepEqual(l[K(1)], cloudLog()[K(1)]));
  ok("a day nobody opened is filled", () => assert.equal(l[K(3)].numbers["nut-cal"], 1800));
  ok("a day whose programme has no such field is left alone", () => assert.equal(l[K(5)], undefined));
  ok("older than a week is left alone", () => assert.equal(l[K(9)], undefined));
  ok("the filled days were uploaded with everything in them, the typed day was not", () => {
    const u = a.uploads();
    assert.ok(u.includes("From the other phone") && u.includes(K(3)) && u.includes('"filled"'));
    assert.ok(!u.includes(K(1)) && !u.includes(K(5)) && !u.includes(K(9)));
  });
  ok("the screen says where a number comes from, and only there", () => {
    assert.equal(a.field("Calories").value, "1000");
    assert.equal(a.w.document.querySelectorAll("[data-filled]").length, 3);
    assert.match(a.w.document.querySelector("[data-filled]").textContent, /^MyFitnessPal · 2 meals$/);
  });

  a.server.meals = [...mealRows(), meal(K(0), 500, 10, 15, 70)];
  await a.comeBack();
  l = a.log();
  ok("the next meal: filled numbers grow, the typed one stays", () =>
    assert.deepEqual(l[K(0)].numbers, { "nut-pro": 77, "nut-cal": 1500, "nut-fat": 45, "nut-carb": 175 }));
  ok("and the screen follows", () => { assert.equal(a.field("Calories").value, "1500"); assert.match(a.text(), /MyFitnessPal · 3 meals/); });

  await a.type("Fat"); await a.leave("Fat");
  ok("tapping in and out keeps the field on the meals", () => assert.equal(a.log()[K(0)].filled["nut-fat"], 45));

  await a.type("Calories", "1450"); await a.leave("Calories");
  ok("typing over a filled number makes it the client's", () => { const d = a.log()[K(0)]; assert.equal(d.numbers["nut-cal"], 1450); assert.ok(!("nut-cal" in d.filled)); });

  // Mid-typing while new meals arrive.
  await a.type("Carbs", "16");
  a.server.meals = [...a.server.meals, meal(K(0), 200, 5, 5, 20)];
  await a.comeBack();
  ok("new meals never disturb what is being typed", () => assert.equal(a.field("Carbs").value, "16"));
  await a.type("Carbs", "160"); await a.leave("Carbs");
  l = a.log();
  ok("the typed numbers win, the untouched field followed", () =>
    assert.deepEqual(l[K(0)].numbers, { "nut-pro": 77, "nut-cal": 1450, "nut-fat": 50, "nut-carb": 160 }));

  await a.type("Calories", ""); await a.leave("Calories"); await wait(150);
  ok("clearing a typed number gives the field back to the meals", () => {
    assert.equal(a.log()[K(0)].numbers["nut-cal"], 1700);
    assert.equal(a.field("Calories").value, "1700");
    assert.equal(a.log()[K(0)].filled["nut-cal"], 1700);
  });

  a.server.foodFails = true;
  await a.comeBack();
  ok("a failed read keeps everything", () => assert.equal(a.log()[K(0)].numbers["nut-cal"], 1700));
  a.server.foodFails = false; a.server.meals = [];
  await a.comeBack();
  ok("no meals any more: numbers stay, nothing becomes 0 or empty", () => assert.equal(a.log()[K(0)].numbers["nut-cal"], 1700));
  a.close();
}
{
  const a = await boot({ meals: [] });
  ok("a person without meals: the log is exactly the cloud's, nothing uploaded, no mention on screen", () => {
    assert.deepEqual(a.log(), cloudLog()); assert.equal(a.uploads(), ""); assert.ok(!a.text().includes("MyFitnessPal"));
  });
  await a.type("Calories", "1234"); await a.leave("Calories");
  ok("and typing works as before, without a mark", () => { const d = a.log()[K(0)]; assert.equal(d.numbers["nut-cal"], 1234); assert.ok(!("filled" in d)); });
  a.close();
}
done();
