// test-swap-last.mjs — a swapped lift shows its last numbers even when they were
// logged in another slot. Run: node test-swap-last.mjs   — MUST end "0 failed".
//
// Why it exists (28 Nov 2026): hip thrust (lo-2, Session B) swapped to Bulgarian
// split squat showed "First time doing this — no previous data", although every
// earlier Bulgarian split squat was logged under lo-1 in Session A. Loads are
// keyed per slot on purpose; the fix only adds a read-only fallback by movement.
import fs from "fs";
import { execSync } from "child_process";
import { JSDOM } from "jsdom";
import { lastLoadsByMovement, loadKeyFor, slugify } from "./src/core/engine.js";
import { blocksFor, slotOptionsFor } from "./src/core/program-schema.js";

let passed = 0, failed = 0;
const ok = (cond, msg) => { if (cond) passed++; else { failed++; console.log("FAIL", msg); } };

const names = { "lo-1": "Bulgarian split squat", "lo-2": "Barbell hip thrust", "up-1": "Incline dumbbell press" };
const nameFor = (id) => names[id] || id;

const log = {
  "2026-11-03": { loads: { "lo-1": [{ w: 16, r: 10 }, { w: 16, r: 9 }], "lo-2": [{ w: 80, r: 10 }] } },
  "2026-11-10": { loads: { "lo-1": [{ w: 18, r: 10 }, { w: 18, r: 8 }] } },
  "2026-11-12": { loads: { "up-1": [{ w: null, r: null }] } },            // empty sets: ignored
  "2026-11-15": { loads: { "lo-2::bulgarian-split-squat": [{ w: 20, r: 8 }] }, subs: { "lo-2": { name: "Bulgarian split squat" } } },
};

// 1. Viewing 15 Nov (the day of the swap): newest earlier BSS is lo-1 on 10 Nov.
const before15 = lastLoadsByMovement(log, "2026-11-15", nameFor);
const bss = before15[slugify("Bulgarian split squat")];
ok(bss && bss.key === "lo-1", `fallback comes from lo-1, got ${bss && bss.key}`);
ok(bss && bss.entries[0].w === 18, "fallback is the NEWEST earlier day (18 kg on 10 Nov)");
ok(bss && bss.dateObj.getDate() === 10, "fallback date is 10 Nov");

// 2. The swap day itself is never its own "last".
ok(!Object.values(before15).some((v) => v.key === "lo-2::bulgarian-split-squat"), "same-day swap excluded");

// 3. Later, the swap's own log (a "::" key) counts as the movement's history too.
const after = lastLoadsByMovement(log, "2026-11-20", nameFor);
ok(after["bulgarian-split-squat"].key === "lo-2::bulgarian-split-squat", "swap key feeds the movement history");
ok(after["bulgarian-split-squat"].entries[0].w === 20, "newest is the 15 Nov swap");

// 4. Other movements stay separate; days with only empty sets are skipped.
ok(after["barbell-hip-thrust"] && after["barbell-hip-thrust"].key === "lo-2", "hip thrust history kept under its own name");
ok(!after["incline-dumbbell-press"], "empty-set day is not history");

// 5. Nothing before the first log.
ok(Object.keys(lastLoadsByMovement(log, "2026-11-01", nameFor)).length === 0, "no history before the first day");

// 6. The load key a swap writes to is unchanged by this fix (slot-scoped storage stays).
ok(loadKeyFor("lo-2", log["2026-11-15"]) === "lo-2::bulgarian-split-squat", "swap still writes to its own slot key");

// 7. Unknown ids degrade quietly (name falls back to the id, no crash).
ok(lastLoadsByMovement({ "2026-11-01": { loads: { "zz-9": [{ w: 1, r: 1 }] } } }, "2026-12-01", nameFor)["zz-9"], "unknown id keyed by its id");
ok(Object.keys(lastLoadsByMovement(undefined, "2026-12-01", nameFor)).length === 0, "missing log is safe");

// ---------------------------------------------------------------------------
// 8. On screen (31 Dec 2026): the NEWEST log of the movement wins. Barbell bench
// swapped in for dumbbell bench showed "43d ago" (the previous swap) although it
// had been done as its own exercise 13 days earlier. Drives the real app signed
// out in a fake browser; exercises are picked from this client's own programme.
const prefix = (fs.readFileSync("src/config.jsx", "utf8").match(/STORAGE_PREFIX\s*=\s*"([^"]+)"/) || [])[1];
const progFile = fs.readdirSync("src/core").find((f) => /^program-(juha|henna|joonatan|ville)\.js$/.test(f));
const { PROGRAM } = await import("./src/core/" + progFile);
execSync("npx esbuild src/entry.jsx --bundle --outfile=/tmp/test-swap-last-bundle.js --loader:.jsx=jsx --log-level=error");
const bundle = fs.readFileSync("/tmp/test-swap-last-bundle.js", "utf8");
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const pad = (n) => String(n).padStart(2, "0");
const day = (ago) => { const d = new Date(); d.setDate(d.getDate() - ago); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };

const blocks = blocksFor(PROGRAM, "strength");
const options = slotOptionsFor(PROGRAM, "strength").map((o) => (typeof o === "string" ? o : o.value ?? o.id ?? o.key)).filter((k) => blocks[k]);
const blockKey = options.find((k) => blocks[k].exercises.some((e) => e.sets));
const X = blocks[blockKey].exercises.find((e) => e.sets);                       // the slot being trained today
const sameDay = new Set(blocks[blockKey].exercises.map((e) => slugify(e.name)));
const Y = Object.values(blocks).flatMap((b) => b.exercises).find((e) => e.sets && !sameDay.has(slugify(e.name))) // the lift swapped in
  || blocks[blockKey].exercises.find((e) => e.sets && e.id !== X.id);
const set = (w) => [{ w, r: 8 }];

async function lastLines(history, todayRec) {
  const dom = new JSDOM(`<!DOCTYPE html><div id="root"></div>`, {
    url: "https://yellowg-dev.github.io/Test-PTapp/", runScripts: "outside-only", pretendToBeVisual: true,
  });
  const w = dom.window;
  w.fetch = async () => ({ ok: true, status: 200, headers: { get: () => "application/json" }, json: async () => [], text: async () => "[]" });
  w.localStorage.setItem(prefix + "log", JSON.stringify({ ...history, [day(0)]: todayRec }));
  w.localStorage.setItem(prefix + "overrides", JSON.stringify({ [day(0)]: { strength: blockKey } }));
  w.eval(bundle);
  await wait(1200);
  const tab = [...w.document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Train");
  tab.click();
  await wait(400);
  const lines = [...w.document.querySelectorAll("p")].map((p) => p.textContent.trim()).filter((t) => t.startsWith("Last"));
  w.close();
  return lines;
}
const swap = { subs: { [X.id]: { name: Y.name, reason: null } } };
const swapKey = `${X.id}::${slugify(Y.name)}`;

const a = await lastLines({ [day(43)]: { loads: { [swapKey]: set(71) }, ...swap }, [day(13)]: { loads: { [Y.id]: set(81) } } }, swap);
ok(a.some((t) => t === "Last (in another session): 81×8 · 13d ago"), `swap shows the newer log from the other slot, got ${JSON.stringify(a)}`);
ok(!a.some((t) => t.includes("43d ago")), "the older swap is not shown");

const b = await lastLines({ [day(43)]: { loads: { [X.id]: set(72) } }, [day(13)]: { loads: { [`${Y.id}::${slugify(X.name)}`]: set(82) }, subs: { [Y.id]: { name: X.name } } } }, {});
ok(b.some((t) => t === "Last (in another session): 82×8 · 13d ago"), `prescribed lift shows a newer swap of itself, got ${JSON.stringify(b)}`);

const c = await lastLines({ [day(43)]: { loads: { [Y.id]: set(83) } }, [day(13)]: { loads: { [swapKey]: set(73) }, ...swap } }, swap);
ok(c.some((t) => t === "Last: 73×8 · 13d ago"), `own slot stays when it is the newest, got ${JSON.stringify(c)}`);

const d = await lastLines({ [day(13)]: { loads: { [X.id]: set(74) } } }, swap);
ok(!d.some((t) => t.includes("74×8")), "a swap never shows the prescribed lift's numbers");

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
