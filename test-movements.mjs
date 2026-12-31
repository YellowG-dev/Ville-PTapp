// test-movements.mjs — reps chart for bodyweight lifts, and known names offered
// while a swap is typed. Run: node test-movements.mjs   — MUST end "0 failed".
//
// Why it exists (31 Dec 2026): pull-ups are logged at 0 kg, so the "Getting
// stronger" chart was a flat line at 0 while the reps went up. And "Ped Dec",
// typed once for "Pec Dec", had started a second history for the same machine.
// Runs unchanged in all four client repos; the logs below are made up.
import fs from "fs";
import { execSync } from "child_process";
import { JSDOM, VirtualConsole } from "jsdom";
import { slugify, lastLoadsByMovement } from "./src/core/engine.js";
import { blocksFor, slotOptionsFor } from "./src/core/program-schema.js";
import { strengthSeries, knownMovements, suggestMovements, canonicalName, lastDoneLabel } from "./src/core/movements.js";

let passed = 0, failed = 0;
const ok = (cond, msg) => { if (cond) passed++; else { failed++; console.log("FAIL", msg); } };
const sets = (w, ...reps) => reps.map((r) => ({ w, r }));

/* 1. reps or kilos */
const pull = {
  "2026-08-11": { loads: { "up-2": sets(65, 10, 10, 10, 10) } },           // assisted/pulldown days, loaded
  "2026-10-28": { loads: { "up-2": sets(0, 8, 7, 6, 6) } },
  "2026-11-26": { loads: { "row::pull-up": sets(0, 8, 8, 6, 5) } },        // same movement, as a swap
  "2026-12-18": { loads: { "up-2": [...sets(0, 8, 8, 7, 6), { w: 0, r: null }] } },
  "2026-12-31": { loads: { "up-2": sets(0, 20) } },                        // today
};
const p = strengthSeries(pull, ["up-2", "row::pull-up"], "2026-12-31");
ok(p.mode === "reps", "pull-ups at 0 kg chart reps");
ok(p.data.map((d) => d.totalReps).join() === "27,27,29", `total reps per session, got ${p.data.map((d) => d.totalReps)}`);
ok(p.latest.best === 8 && p.latest.sets === 4, "latest: best set and sets with reps only");
ok(!p.data.some((d) => d.date === "2026-08-11"), "loaded sessions are left out of a reps chart");
ok(!p.data.some((d) => d.date === "2026-12-31"), "today is left out");

const weighted = strengthSeries({ ...pull, "2026-12-20": { loads: { "up-2": sets(5, 6, 6) } } }, ["up-2"], "2026-12-31");
ok(weighted.mode === "kg" && weighted.data.at(-1).maxWeight === 5, "adding load switches the chart to kilos");
const bench = { "2026-12-01": { loads: { b: sets(80, 8, 8) } }, "2026-12-08": { loads: { b: sets(null, 8, 8) } } };
ok(strengthSeries(bench, ["b"], "x").mode === "kg", "a forgotten kg box does not flip a loaded lift");
ok(strengthSeries({ "2026-12-01": { loads: { b: [{ w: 0, r: 5 }, { w: 20, r: 8 }] } } }, ["b"], "x").mode === "kg", "one 0 kg warm-up set does not flip it either");
ok(strengthSeries({ "2026-12-01": { loads: { b: sets(null, 12, 10) } } }, ["b"], "x").data[0].totalReps === 22, "reps with an empty kg box count");
ok(strengthSeries({}, ["b"], "x").data.length === 0 && strengthSeries(undefined, ["b"], "x").data.length === 0, "no history is safe");

/* 2. known names */
const log = {
  "2026-12-18": { loads: { "up-2": sets(0, 8) } },
  "2026-12-25": { subs: { lp: { name: "Pec Dec" }, z: { name: "Nothing" } }, loads: { "lp::pec-dec": sets(45, 12) } },
};
const nameFor = (id) => ({ "up-2": "Pull-up" }[id] || id);
const known = knownMovements({
  log, programNames: ["Pull-up", "Barbell bench press", "Dumbbell bench press"],
  libraryNames: ["Pull Up", "Reverse pec deck", "Seated cable row"], lastByMovement: lastLoadsByMovement(log, "2026-12-31", nameFor),
});
const names = (t, o) => suggestMovements(t, known, o).map((k) => k.name);
ok(known.filter((k) => slugify(k.name) === "pull-up").length === 1, "one entry per spelling, the programme's wins");
ok(!known.some((k) => k.name === "Nothing"), "a typed name without any logged set is not offered");
for (const t of ["ped d", "ped dec", "Pec D", "pec deck", "pecdec"]) ok(names(t)[0] === "Pec Dec", `"${t}" offers Pec Dec first, got ${names(t)}`);
for (const t of ["pullup", "pull up", "Pull-ups"]) ok(names(t)[0] === "Pull-up", `"${t}" offers Pull-up, got ${names(t)}`);
ok(names("bench barb").join() === "Barbell bench press", "words in any order");
ok(names("bench", { exclude: ["Dumbbell bench press"] }).join() === "Barbell bench press", "the prescribed lift is not offered as its own swap");
ok(names("p").length === 0 && names("").length === 0, "nothing below two letters");
ok(names("nordic curl").length === 0, "an unknown exercise gets no suggestion");
ok(canonicalName("pull up", known) === "Pull-up" && canonicalName(" PEC DEC ", known) === "Pec Dec", "hyphens, spaces and capitals are corrected");
ok(canonicalName("Ped Dec", known) === "Ped Dec", "a similar name is never changed silently");
ok(lastDoneLabel(suggestMovements("pec", known)[0].last, new Date(2026, 11, 31)) === "6d ago", "a suggestion says when it was last done");

/* 3. on screen */
const prefix = (fs.readFileSync("src/config.jsx", "utf8").match(/STORAGE_PREFIX\s*=\s*"([^"]+)"/) || [])[1];
const progFile = fs.readdirSync("src/core").find((f) => /^program-(juha|henna|joonatan|ville)\.js$/.test(f));
const { PROGRAM } = await import("./src/core/" + progFile);
execSync("npx esbuild src/entry.jsx --bundle --outfile=/tmp/test-movements-bundle.js --loader:.jsx=jsx --log-level=error");
const bundle = fs.readFileSync("/tmp/test-movements-bundle.js", "utf8");
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const pad = (n) => String(n).padStart(2, "0");
const day = (ago) => { const d = new Date(); d.setDate(d.getDate() - ago); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };

async function boot(stored, overrides) {
  const dom = new JSDOM(`<!DOCTYPE html><div id="root"></div>`, {
    url: "https://yellowg-dev.github.io/Test-PTapp/", runScripts: "outside-only", pretendToBeVisual: true, virtualConsole: new VirtualConsole(),
  });
  const w = dom.window;
  w.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  w.fetch = async () => ({ ok: true, status: 200, headers: { get: () => "application/json" }, json: async () => [], text: async () => "[]" });
  w.localStorage.setItem(prefix + "log", JSON.stringify(stored));
  w.localStorage.setItem(prefix + "overrides", JSON.stringify(overrides || {}));
  w.eval(bundle);
  await wait(1200);
  const button = (t) => [...w.document.querySelectorAll("button")].find((b) => b.textContent.trim() === t);
  const click = async (el) => { el.click(); await wait(250); };
  const type = async (el, v) => {
    Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, "value").set.call(el, v);
    el.dispatchEvent(new w.Event("input", { bubbles: true }));
    await wait(100);
  };
  return { w, button, click, type, today: () => JSON.parse(w.localStorage.getItem(prefix + "log") || "{}")[day(0)] || {} };
}

{
  const a = await boot({ [day(9)]: { loads: { zz: sets(0, 8, 7, 6, 6) } }, [day(2)]: { loads: { zz: sets(0, 8, 8, 7, 6) } } });
  await a.click(a.button("Progress"));
  const text = a.w.document.body.textContent;
  ok(text.includes("Latest: 29 reps in 4 sets, best set 8."), "Progress shows the reps of a bodyweight lift");
  a.w.close();
}
{
  const a = await boot({ [day(9)]: { loads: { zz: sets(50, 8) } }, [day(2)]: { loads: { zz: sets(55, 8) } } });
  await a.click(a.button("Progress"));
  ok(a.w.document.body.textContent.includes("Heaviest set of each session, in kg."), "Progress keeps kilos for a loaded lift");
  a.w.close();
}

const blocks = blocksFor(PROGRAM, "strength");
const blockKey = slotOptionsFor(PROGRAM, "strength").map((o) => o.value).filter((k) => blocks[k])
  .find((k) => blocks[k].exercises.some((e) => e.sets && e.pattern));
if (!blockKey) console.log("(no typed swaps in this client's programme: on-screen swap checks not applicable)");
else {
  const hist = { [day(6)]: { subs: { q: { name: "Pec Dec" } }, loads: { "q::pec-dec": sets(45, 12) } } };
  const a = await boot(hist, { [day(0)]: { strength: blockKey } });
  const X = blocks[blockKey].exercises.find((e) => e.sets && e.pattern);
  await a.click(a.button("Train"));
  await a.click(a.button("Swap exercise"));
  const box = () => a.w.document.querySelector('input[placeholder="Something else…"]');
  await a.type(box(), "ped dec");
  const hits = [...a.w.document.querySelectorAll("[data-swap-hit]")];
  ok(hits[0]?.textContent === "Pec Dec6d ago", `typing a slip offers the known name, got ${hits.map((h) => h.textContent)}`);
  await a.click(hits[0]);
  ok(a.today().subs?.[X.id]?.name === "Pec Dec", "tapping the suggestion saves the known name");
  ok([...a.w.document.querySelectorAll("p")].some((e) => e.textContent.trim() === "Last (in another session): 45×12 · 6d ago"), "and its history shows at once");
  await a.click(a.button("Back to prescribed"));
  await a.click(a.button("Swap exercise"));
  await a.type(box(), "pec-dec"); await a.click(a.button("Use"));
  ok(a.today().subs?.[X.id]?.name === "Pec Dec", "Use saves the known spelling");
  await a.click(a.button("Back to prescribed"));
  await a.click(a.button("Swap exercise"));
  await a.type(box(), "Zottman wave");
  ok(a.w.document.body.textContent.includes("No match."), "an unknown name says it starts its own history");
  await a.click(a.button("Use"));
  ok(a.today().subs?.[X.id]?.name === "Zottman wave", "a new exercise can still be typed freely");
  a.w.close();
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
