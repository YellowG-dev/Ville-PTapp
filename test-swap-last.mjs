// test-swap-last.mjs — a swapped lift shows its last numbers even when they were
// logged in another slot. Run: node test-swap-last.mjs   — MUST end "0 failed".
//
// Why it exists (28 Nov 2026): hip thrust (lo-2, Session B) swapped to Bulgarian
// split squat showed "First time doing this — no previous data", although every
// earlier Bulgarian split squat was logged under lo-1 in Session A. Loads are
// keyed per slot on purpose; the fix only adds a read-only fallback by movement.
import { lastLoadsByMovement, loadKeyFor, slugify } from "./src/core/engine.js";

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

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
