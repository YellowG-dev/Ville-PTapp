// test-break-rule-app.mjs — the break rule on screen (Coach-PTapp
// briefs/break-rule.md). Run: node test-break-rule-app.mjs  — MUST end "0 failed".
//
// Drives the real app, signed out, in a fake browser, with a made-up programme
// and made-up scores. The rule itself is tested in test-break-rule.mjs.
import fs from "fs";
import { execSync } from "child_process";
import { JSDOM, VirtualConsole } from "jsdom";
import { validate } from "./src/core/program-schema.js";
import { variantsFor } from "./src/core/patterns.js";

let passed = 0, failed = 0;
const ok = (cond, msg) => { if (cond) passed++; else { failed++; console.log("FAIL", msg); } };

const config = fs.readFileSync("src/config.jsx", "utf8");
const prefix = config.match(/STORAGE_PREFIX\s*=\s*"([^"]+)"/)[1];
const clientName = config.match(/CLIENT_NAME\s*=\s*"([^"]+)"/)[1];
const BUNDLE = "/tmp/test-break-rule-app-bundle.js";
execSync(`npx esbuild src/entry.jsx --bundle --outfile=${BUNDLE} --loader:.jsx=jsx --log-level=error`);
const bundle = fs.readFileSync(BUNDLE, "utf8");

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const pad = (n) => String(n).padStart(2, "0");
const date = (ago) => { const d = new Date(); d.setDate(d.getDate() - ago); return d; };
const day = (ago) => { const d = date(ago); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const long = (ago) => date(ago).toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" });

/* ------------------------------ the programme ----------------------------- */

const ex = (id, name, pattern) => ({ id, name, pattern, presc: "3x8", sets: 3 });
const session = (id, name) => ({ cat: "cardio", label: name, exercises: [{ id, name, presc: "Easy" }] });
const blocks = {
  strength: { a: { label: "Workout A", exercises: [ex("zz-1", "Squat one", "squat"), ex("zz-2", "Press one", "horizontal-press")] } },
  run: { easy: session("zz-run", "Easy run") },
  cardio: { zone2: session("zz-z2", "Zone two") },
};
const today = { strength: "a", run: "easy", cardio: "zone2" };
const week = Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((d) => [d, today]));
const slots = Object.keys(blocks);
const base = {
  id: "made-up", clientName, slots, blocks, schedule: { A: week, B: week },
  slotMeta: { strength: { label: "Strength", color: "#E3A23C" }, run: { label: "Run", color: "#E8806A" }, cardio: { label: "Cardio", color: "#4CB6C4" } },
  slotOptions: Object.fromEntries(slots.map((s) => [s, [...Object.keys(blocks[s]).map((value) => ({ value, label: value })), { value: null, label: "None" }]])),
  tracking: { scales: ["zz-s"] },
  daily: [{ key: "check", cat: "check", title: "Checks", tasks: [{ id: "zz-s", name: "Daily score", type: "scale", scale: [1, 2, 3, 4, 5], presc: "1 to 5" }] }],
};
const RULED = { ...base, breakRule: {
  scaleId: "zz-s", breakAt: 4, cautionAt: 3, releaseAt: 2, minDays: 3,
  breakSlots: ["run"], breakBlocks: [], patterns: ["squat"], lastSlots: ["run"], lastBlocks: [],
  flag: { id: "zz-flag", label: "Extra question?", advice: "Some advice." },
  test: { id: "zz-test", label: "First step done", options: [{ label: "Option one", value: "one" }, { label: "Option two", value: "two" }] },
  notes: { break: { "cardio/zone2": "Keep it easy.", "run/easy": "Wait with this." }, caution: {}, ease: {} }, title: "Made-up break",
} };
ok(validate(RULED).errors.length === 0, `the programme is valid: ${validate(RULED).errors}`);
const s = (v, more) => ({ done: {}, scales: { "zz-s": v }, ...more });

/* -------------------------------- the app --------------------------------- */

async function boot(log, program = RULED) {
  const dom = new JSDOM(`<!DOCTYPE html><div id="root"></div>`, {
    url: "https://yellowg-dev.github.io/Test-PTapp/", runScripts: "outside-only", pretendToBeVisual: true, virtualConsole: new VirtualConsole(),
  });
  const w = dom.window, d = w.document;
  w.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  w.scrollTo = () => {};
  w.fetch = async () => ({ ok: true, status: 200, headers: { get: () => "application/json" }, json: async () => [], text: async () => "[]" });
  w.localStorage.setItem(prefix + "log", JSON.stringify(log));
  w.localStorage.setItem(prefix + "programsV2", JSON.stringify({ rows: [{ id: "made-up", effective_from: "-infinity", definition: program }] }));
  w.eval(bundle);
  for (let i = 0; i < 100 && !d.querySelector("h2"); i++) await wait(50);
  const click = async (el) => { if (!el) throw new Error("nothing to click"); el.click(); await wait(60); };
  const buttons = (t, root = d) => [...root.querySelectorAll("button")].filter((b) => b.textContent.trim() === t);
  const card = (title) => {
    const h = [...d.querySelectorAll("h2")].find((x) => x.textContent === title);
    return h && h.closest(".rounded-2xl");
  };
  const a = {
    w, d, click, card,
    tap: (t, root) => click(buttons(t, root)[0]),
    has: (t, root) => buttons(t, root).length > 0,
    go: (label) => click(d.querySelector(`[aria-label="${label}"]`)),
    banner: () => d.querySelector("[data-break-banner]")?.textContent || "",
    badges: (root = d) => root.querySelectorAll("[data-break-badge]").length,
    row: (name) => [...d.querySelectorAll("[role=button]")].find((x) => x.textContent.startsWith(name))?.parentElement,
    done: () => d.body.textContent.match(/(\d+) of (\d+) done/)?.slice(1).join("/"),
    type: async (el, v) => {
      el.focus();
      Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, "value").set.call(el, v);
      el.dispatchEvent(new w.Event("input", { bubbles: true }));
      await wait(30);
      el.blur();
      await wait(30);
    },
    stored: () => JSON.parse(w.localStorage.getItem(prefix + "log")),
    rec: (ago = 0) => a.stored()[day(ago)] || {},
  };
  return a;
}
const score = (a, n) => a.tap(String(n), a.card("Checks"));

const checks = {
  "no rule: the app as before": async () => {
    const a = await boot({ [day(0)]: s(4) }, base);
    ok(!a.banner() && a.badges() === 0 && !a.d.querySelector("[data-break-flag]"), "no banner, badge or question without a rule");
    ok(a.done() === "1/5", `everything counts without a rule, got ${a.done()}`);
  },

  "break": async () => {
    const before = { [day(0)]: s(4) };
    const a = await boot(before);
    const text = `Made-up breakOn a break until at least ${long(-3)}, and until you log 2 or lower.`;
    ok(a.banner() === text, `banner on Today, got "${a.banner()}"`);
    ok(a.done() === "1/3", `paused tasks are not in the day's count, got ${a.done()}`);
    const run = () => a.card("Easy run");
    ok(a.badges(run()) === 1 && run().textContent.includes("Wait with this."), "the paused session has the badge and its note");
    ok(!a.has("All", run()) && !run().querySelector(".border-t"), "it is collapsed, and has no All");
    ok(a.card("Zone two").textContent.includes("Keep it easy.") && a.badges(a.card("Zone two")) === 0, "a note shows on a session that is not paused");
    ok(JSON.stringify(a.stored()) === JSON.stringify(before), "the rule writes nothing to the log");
    await a.click(run().querySelector("[role=button]"));
    await a.click([...run().querySelectorAll("[role=button]")][1]);
    ok(a.rec().done["zz-run"] === true && a.badges(run()) === 0 && a.done() === "2/4", `logged anyway, it counts as normal, got ${a.done()}`);
  },

  "break, the date has passed": async () => {
    const a = await boot({ [day(5)]: s(4), [day(4)]: s(3) });
    ok(a.banner() === "Made-up breakOpens when you log 2 or lower.", `got "${a.banner()}"`);
  },

  "caution": async () => {
    const a = await boot({ [day(1)]: s(3) });
    ok(a.banner() === "Made-up breakRun is off until you log 2 or lower.", `got "${a.banner()}"`);
    ok(a.badges() === 1 && a.badges(a.card("Easy run")) === 1, "only the last session is paused");
    await score(a, 2);
    ok(!a.banner() && a.badges() === 0, "a 2 opens it at once");
  },

  "first step": async () => {
    const a = await boot({ [day(6)]: s(4), [day(0)]: s(2) });
    const wait2 = "Made-up breakRun opens after the first step and a score of 2 or lower the next day.";
    ok(a.banner() === wait2 + "First step doneOption oneOption two", `got "${a.banner()}"`);
    await a.tap("Option two");
    ok(a.rec().choices["zz-test"] === "two" && a.banner().includes(`First step done ${long(0)}.`), "the button is stored and the date shows");
    await a.tap("Option two");
    ok(!a.rec().choices["zz-test"] && !a.banner().includes(`First step done ${long(0)}.`), "a second tap undoes it");
  },

  "first step on an earlier day": async () => {
    const a = await boot({ [day(6)]: s(4), [day(2)]: s(2, { choices: { "zz-test": "one" } }) });
    ok(a.banner().endsWith(`First step done ${long(2)}.`), `the date, no buttons, got "${a.banner()}"`);
    await score(a, 2);
    ok(!a.banner() && a.badges() === 0, "a 2 on a later day opens everything");
  },

  "the extra question": async () => {
    const a = await boot({ [day(0)]: s(2) });
    const q = () => a.d.querySelector("[data-break-flag]");
    ok(!q(), "no question at a low score");
    await score(a, 3);
    ok(q()?.textContent === "Extra question?YesNo" && a.banner().includes("is off"), "asked from cautionAt up");
    await a.tap("Yes", q());
    ok(a.rec().choices["zz-flag"] === "yes" && q().textContent.includes("Some advice."), "yes is stored and shows the advice");
    ok(a.banner().includes("On a break until at least"), "a yes counts as the highest score");
    await a.tap("No", q());
    ok(a.rec().choices["zz-flag"] === "no" && !q().textContent.includes("Some advice.") && a.banner().includes("is off"), "no takes it back");
    await score(a, 1);
    ok(!q() && !a.banner(), "correcting the score restores the day");
  },

  "paused exercise in Train": async () => {
    const a = await boot({ [day(0)]: s(4) });
    await a.tap("Train");
    ok(a.banner().includes("On a break until at least"), "banner on Train");
    ok(a.d.body.textContent.includes("0 of 1 exercises done"), "the Train counter skips it");
    const paused = () => a.row("Squat one"), other = () => a.row("Press one");
    ok(a.badges(paused()) === 1 && a.badges(other()) === 0, "badge on the paused exercise only");
    ok(paused().querySelectorAll("input").length === 0 && other().querySelectorAll("input").length > 0, "its set boxes are hidden");
    await a.tap("Do it anyway", paused());
    const boxes = [...paused().querySelectorAll('input[aria-label$="reps"]')];
    ok(boxes.length > 0 && !a.has("Do it anyway", paused()), "Do it anyway opens them");
    for (let i = 0; i < boxes.length; i++) await a.type(paused().querySelectorAll('input[aria-label$="reps"]')[i], "8");
    ok(a.rec().done["zz-1"] === true && a.badges(paused()) === 0 && a.d.body.textContent.includes("1 of 2 exercises done"), "done anyway, it counts once");
  },

  "sets already logged are never hidden": async () => {
    const a = await boot({ [day(0)]: s(4, { loads: { "zz-1": [{ w: 20, r: 8 }] } }) });
    await a.tap("Train");
    const box = a.row("Squat one").querySelector('input[aria-label="Squat one set 1 reps"]');
    ok(box?.value === "8", "the logged set is in view");
  },

  "replacement": async () => {
    const a = await boot({ [day(3)]: { done: {}, subs: { "zz-2": { name: "Long walk" } }, loads: { "zz-2::long-walk": [{ w: 0, r: 30 }] } }, [day(0)]: s(4) });
    await a.tap("Train");
    const variant = variantsFor("squat", { prescribedName: "Squat one" })[0].name;
    const press = variantsFor("horizontal-press", { prescribedName: "Press one" })[0].name;
    await a.tap("Swap exercise", a.row("Press one"));
    ok(a.row("Press one").textContent.includes(press), "an exercise that is not paused offers its variants");
    await a.tap("Choose a replacement", a.row("Squat one"));
    ok(!a.row("Squat one").textContent.includes(variant) && a.row("Squat one").textContent.includes("Type what you do instead."), "a paused one does not");
    const box = a.row("Squat one").querySelector('input[placeholder="Something else…"]');
    await a.type(box, "long wa");
    const hit = a.row("Squat one").querySelector("[data-swap-hit]");
    ok(hit?.textContent.startsWith("Long walk"), "a known name is offered while typing");
    await a.click(hit);
    ok(a.rec().subs["zz-1"].name === "Long walk" && a.badges(a.row("Long walk")) === 0, "the replacement is saved and not paused");
    ok(a.d.body.textContent.includes("1 of 2 exercises done"), "and counts once");
  },

  "All": async () => {
    const a = await boot({ [day(0)]: s(4) });
    await a.tap("All", a.card("Workout A"));
    ok(a.rec().done["zz-2"] === true && !("zz-1" in a.rec().done), "All leaves the paused exercise alone");
    ok(a.card("Workout A").textContent.includes("1/1"), "the summary counts without it");
  },

  "other days": async () => {
    const a = await boot({ [day(2)]: s(2), [day(1)]: s(4) });
    ok(a.banner().includes(long(-2)), "today is on a break from yesterday's score");
    await a.go("Previous day");
    ok(a.banner().includes("On a break"), "the day of the score");
    await a.go("Previous day");
    ok(!a.banner() && a.badges() === 0, "a past day uses the scores up to that day");
    await a.tap("Back to today");
    await a.go("Next day");
    ok(a.banner().includes("On a break"), "tomorrow is before the earliest release date");
    await a.go("Next day");
    ok(!a.banner() && a.badges() === 0, "from that date on, a day to come shows no break");
  },

  "Calendar": async () => {
    const a = await boot({ [day(0)]: s(4) });
    await a.tap("Calendar");
    const panel = [...a.d.querySelectorAll("div.border-l-4")];
    const slot = (t) => panel.find((x) => x.querySelector("p")?.textContent === t);
    ok(a.badges(slot("Easy run")) === 1 && a.badges(slot("Zone two")) === 0, "the day panel labels the paused session");
    ok(a.badges(slot("Workout A")) === 1, "and the one paused exercise");
  },
};
// Each check has its own browser window, so they can share the waiting time.
await Promise.all(Object.entries(checks).map(async ([name, run]) => {
  try { await run(); } catch (e) { failed++; console.log("FAIL", name, "—", e.message); }
}));

// The sign-in e-mail holds only a code, so nothing may talk about a link.
ok(!/opens in Safari instead/.test(bundle), "the sign-in text does not mention a link");

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
