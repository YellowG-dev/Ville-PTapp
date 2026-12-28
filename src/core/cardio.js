// cardio.js — pure logic for repeatable cardio: matching wearable workouts to
// a planned session, HR zones, pace, and the weekly minutes total.
//
// No React, no Supabase, no Date.now() without an injectable clock — every
// date-bearing function below takes the date(s) it needs as an argument, the
// same convention engine.js uses. Safe to import and test under plain node.
//
// isRealSession lives here rather than in wearables.js because wearables.js
// imports supabase.js and config.jsx, which would make this file untestable
// in plain node the moment it imported wearables.js back. wearables.js
// re-exports isRealSession so nothing that already imports it from there
// breaks.

import { dateKey } from "./dates.js";
import { resolveSchedule } from "./engine.js";
import { blocksFor, STANDARD_SLOTS, NON_CARDIO_SLOTS } from "./program-schema.js";

/* ------------------------------ recorded ----------------------------------- */

// Oura logs housework and walking as "workouts". A session counts when the
// client started or entered it (workout_heart_rate, manual), or when Oura
// detected it and the client accepted it ("confirmed") AND it is a real sport.
// Set by John on 29 Sep 2026: these sports never count, and a confirmed walk
// counts only from 30 minutes. Autodetected rows the client has not accepted
// never count. Polar and Garmin rows have no source field and are all real
// sessions: the person started them on the watch.
export const OURA_EXCLUDED_SPORTS = ["houseWork", "yardwork", "stretching", "other"];
export const OURA_WALK_MIN_MINUTES = 30;

export function isRealSession(w) {
  if (!w) return false;
  if (w.vendor !== "oura") return true;
  if (w.source === "workout_heart_rate" || w.source === "manual") return true;
  if (w.source !== "confirmed") return false;
  if (OURA_EXCLUDED_SPORTS.includes(w.sport)) return false;
  if (w.sport === "walking") return Number(w.duration_minutes) >= OURA_WALK_MIN_MINUTES;
  return true;
}

// Strength and yoga are the two slots that are logged but are not cardio
// (decided 1 Oct 2026; the list lives in program-schema.js with the slot
// catalogue). A recorded workout whose sport belongs to one of them never
// reaches `planned` or `extras`: matchDay returns it in `nonCardio`, and a
// confirmed one never adds to the weekly cardio minutes.
//
// STRENGTH_SPORTS and isStrengthWorkout predate the generalisation (Phase 5b)
// and stay exported for one release.
export const STRENGTH_SPORTS = ["strengthTraining"];

export function isStrengthWorkout(w) {
  return Boolean(w) && STRENGTH_SPORTS.includes(w.sport);
}

/** The non-cardio slot a watch sport belongs to ("strength" or "yoga"), or null. */
export function nonCardioSlotFor(sport) {
  const s = STANDARD_SLOTS.find((ss) => NON_CARDIO_SLOTS.includes(ss.id) && ss.sports.includes(sport));
  return s ? s.id : null;
}

/**
 * Did the day's PLANNED slots change? True when a slot was moved or cleared,
 * or the day is a skip day. Extras (manual or from the watch) never count —
 * they add to a day, they do not rearrange it. Drives the "Rearranged" badge
 * and the Calendar's dashed day border.
 */
export function plannedChanged(info) {
  if (!info) return false;
  return Object.values(info.moved || {}).some(Boolean) || Boolean(info.skip);
}

/**
 * Subtitle for the "Extra Activity" section, by where the extras came from:
 * all from the watch → "From your watch"; all manual (or legacy entries with
 * no `source`) → "Added from Calendar"; a mix → "From Calendar and your watch".
 */
export function extrasSubtitle(activities) {
  const list = activities || [];
  const watch = list.filter((a) => a && a.source === "wearable").length;
  if (watch === 0) return "Added from Calendar";
  if (watch === list.length) return "From your watch";
  return "From Calendar and your watch";
}

/** Workouts a client actually chose to do — the autodetected noise filtered out. */
export function recordedWorkouts(workouts) {
  return (workouts || []).filter(isRealSession);
}

/* ------------------------------- dedupe ------------------------------------- */

// The same session synced from two vendors is one session, not two. Polar is
// kept over Oura — decided 28 Sep 2026 — the opposite of the sleep-data
// preference in wearables.js, which is a different question (whose reading of
// the SAME night is more trustworthy) answered the other way. Garmin is a watch
// like Polar and also beats Oura (decided 28 Dec 2026).
const WORKOUT_VENDOR_PREFERENCE = ["polar", "garmin", "oura"];

function workoutVendorRank(vendor) {
  const i = WORKOUT_VENDOR_PREFERENCE.indexOf(vendor);
  return i === -1 ? WORKOUT_VENDOR_PREFERENCE.length : i;
}

function windowOf(w) {
  const start = Date.parse(w.started_at);
  if (isNaN(start)) return null;
  const end = start + Math.max(0, Number(w.duration_minutes) || 0) * 60000;
  return { start, end };
}

function overlaps(a, b) {
  return a.start < b.end && b.start < a.end;
}

/**
 * Collapse same-day, overlapping-time-window workouts to one. A workout with
 * no parseable `started_at` cannot be compared and is kept as its own entry.
 */
export function dedupe(workouts) {
  const kept = [];
  for (const w of workouts || []) {
    const win = windowOf(w);
    let mergedInto = -1;
    if (win) {
      for (let i = 0; i < kept.length; i++) {
        if (kept[i].day !== w.day) continue;
        const kw = windowOf(kept[i]);
        if (kw && overlaps(win, kw)) { mergedInto = i; break; }
      }
    }
    if (mergedInto === -1) kept.push(w);
    else if (workoutVendorRank(w.vendor) < workoutVendorRank(kept[mergedInto].vendor)) kept[mergedInto] = w;
  }
  return kept;
}

/**
 * Is `b` another recording of session `a`? True when they share at least half
 * of the shorter one. Stricter than overlaps(): two sessions done back to back
 * can touch by a minute, and answering one must not hide the other.
 */
function sameSession(a, b) {
  const shorter = Math.min(a.end - a.start, b.end - b.start);
  if (!(shorter > 0)) return overlaps(a, b);
  return Math.min(a.end, b.end) - Math.max(a.start, b.start) >= shorter / 2;
}

/* -------------------------------- matching ---------------------------------- */

/**
 * One day's wearable workouts, sorted into a match for a planned cardio slot,
 * an extra, or `nonCardio` (strength and yoga, never cardio), with anything the client has already dismissed or confirmed removed.
 *
 * `info` is a resolveSchedule() result for `date` — the caller already has
 * one for most callers, and computing it again here would risk it disagreeing
 * with what the screen shows. Sport -> slot goes through `cardioTypes[].slot`;
 * a sport with no matching type, or whose type has no `slot`, is extras-only.
 *
 * @returns {{ planned: Record<string, object>, extras: object[], nonCardio: { workout: object, slot: string }[] }}
 */
export function matchDay(date, info, workouts, program, overrides) {
  const dayKey = dateKey(date);
  const ov = (overrides && overrides[dayKey]) || {};
  const dismissed = new Set(Array.isArray(ov.dismissedWorkouts) ? ov.dismissedWorkouts : []);
  const confirmed = new Set(
    (Array.isArray(ov.activities) ? ov.activities : [])
      .filter((a) => a && a.source === "wearable" && a.workout)
      .map((a) => `${a.workout.vendor}:${a.workout.vendorSessionId}`)
  );

  const cardioTypes = Array.isArray(program && program.cardioTypes) ? program.cardioTypes : [];
  const slotForSport = (sport) => {
    const t = cardioTypes.find((ct) => ct.slot && Array.isArray(ct.sports) && ct.sports.includes(sport));
    return t ? t.slot : null;
  };
  const scheduled = (info && info.slots) || {};

  // A planned block may name the watch sports that fill it:
  // `blocks[slot][key].cardio.sports` (decided 13 Nov 2026 — Juha's Zone 2 is
  // "anything long and easy": walk, run, bike, rower; his 4x4 is run, stairs,
  // bike). The list belongs to the BLOCK scheduled that day, so the same slot
  // accepts a walk on a Zone 2 day and not on an interval day. A block with a
  // list is authoritative for its slot: a sport not on it does not fill the
  // slot through `cardioTypes` either. A block with no list behaves exactly as
  // before.
  const blockSports = {};
  for (const [slot, blockKey] of Object.entries(scheduled)) {
    if (!blockKey) continue;
    const blk = blocksFor(program, slot)[blockKey];
    const list = blk && blk.cardio && blk.cardio.sports;
    if (Array.isArray(list)) blockSports[slot] = list;
  }
  const slotByBlock = (sport) => {
    const hit = Object.keys(blockSports).find((slot) => blockSports[slot].includes(sport));
    return hit || null;
  };

  // A session the client has answered stays answered when a second vendor's copy
  // of it arrives later (28 Dec 2026). Oura syncs when the app opens, Garmin twice
  // a day, so the copy usually comes after the tap — and, ranking higher, it would
  // win the merge and be offered again under its own key.
  const answered = (workouts || [])
    .filter((w) => w && w.day === dayKey)
    .filter((w) => dismissed.has(`${w.vendor}:${w.vendor_session_id}`) || confirmed.has(`${w.vendor}:${w.vendor_session_id}`))
    .map(windowOf)
    .filter(Boolean);
  const isAnswered = (w) => {
    const win = windowOf(w);
    return Boolean(win) && answered.some((a) => sameSession(a, win));
  };

  const planned = {};
  const extras = [];
  const nonCardio = [];
  for (const w of dedupe(recordedWorkouts(workouts)).filter((w) => w.day === dayKey)) {
    const key = `${w.vendor}:${w.vendor_session_id}`;
    if (dismissed.has(key) || confirmed.has(key) || isAnswered(w)) continue;
    const ncSlot = nonCardioSlotFor(w.sport);
    if (ncSlot) { nonCardio.push({ workout: w, slot: ncSlot }); continue; }
    const listed = slotByBlock(w.sport);
    if (listed) {
      // Several sessions can qualify for a listed block (two walks in a day).
      // The longest one is the planned session; the others are extras.
      const cur = planned[listed];
      if (!cur) planned[listed] = w;
      else if (blockSports[listed] && Number(w.duration_minutes) > Number(cur.duration_minutes)) {
        extras.push(cur);
        planned[listed] = w;
      } else extras.push(w);
      continue;
    }
    const slot = slotForSport(w.sport);
    if (slot && !blockSports[slot] && scheduled[slot] && !planned[slot]) planned[slot] = w;
    else extras.push(w);
  }
  return { planned, extras, nonCardio };
}

/* --------------------------------- zones ------------------------------------ */

/** True when the programme takes its zones from the client's watch (28 Dec 2026). */
export function usesWatchZones(program) {
  return Boolean(program) && program.hrZonesSource === "garmin";
}

/**
 * `{ lo, hi }` bpm for a zone id, or null (no max HR, no zone table, unknown id).
 *
 * A programme with `hrZonesSource: "garmin"` uses `watchZones` (garmin.js
 * zonesOn) and nothing else. Until they are known the answer is null: the
 * percentages in `hrZones` would give another number under the same zone name.
 */
export function zoneBpm(zoneId, hrMax, program, watchZones = null) {
  if (usesWatchZones(program)) return (watchZones && watchZones[zoneId]) || null;
  if (!hrMax || !zoneId) return null;
  const zones = Array.isArray(program && program.hrZones) ? program.hrZones : [];
  const z = zones.find((zz) => zz.id === zoneId);
  if (!z) return null;
  return { lo: Math.round((hrMax * z.pctMin) / 100), hi: Math.round((hrMax * z.pctMax) / 100) };
}

/** The zone an average heart rate falls in, as its `hrZones` entry, or null. */
export function zoneForHr(bpm, hrMax, program, watchZones = null) {
  const zones = Array.isArray(program && program.hrZones) ? program.hrZones : [];
  if (typeof bpm !== "number") return null;
  if (usesWatchZones(program)) {
    // The highest zone whose floor is reached; above the max HR is still Zone 5.
    const hit = Object.entries(watchZones || {}).filter(([, z]) => Math.round(bpm) >= z.lo).sort((a, b) => b[1].lo - a[1].lo)[0];
    return (hit && zones.find((z) => z.id === hit[0])) || null;
  }
  if (!hrMax) return null;
  const pct = (bpm / hrMax) * 100;
  return zones.find((z) => pct >= z.pctMin && (pct < z.pctMax || (z.pctMax === 100 && pct <= 100))) || null;
}

/* ---------------------------------- pace ------------------------------------- */

/** "m:ss" per km, or null. Pace is never stored for a result — target only. */
export function pace(durationMin, distanceKm) {
  if (typeof durationMin !== "number" || typeof distanceKm !== "number") return null;
  if (!(durationMin > 0) || !(distanceKm > 0)) return null;
  const totalSeconds = Math.round((durationMin / distanceKm) * 60);
  const m = Math.floor(totalSeconds / 60);
  const s = totalSeconds % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

/* ------------------------------ weekly total --------------------------------- */

/** False for a strength or yoga extra; true for everything else, including legacy `{ id, name }` entries. */
export function isCardioActivity(a) {
  return Boolean(a) && !NON_CARDIO_SLOTS.includes(a.kind);
}

/**
 * Confirmed cardio minutes for the 7 days starting `weekStart`: planned
 * cardio sessions' logged duration, plus confirmed cardio extras. A planned
 * strength or yoga block adds nothing, and neither does a non-cardio extra
 * (`kind: "strength"` or `"yoga"`).
 *
 * A planned block counts only through its OWN declared `cardio.durationTaskId`
 * — never guessed from an id pattern — read from `log[day].numbers`. No task
 * declared, or nothing logged under it, counts 0; never estimate. Each day is
 * scored against the programme in force on that day (`programOrResolver` may
 * be a resolver), so a week that crosses a version boundary still adds up
 * correctly.
 */
export function weeklyCardioMinutes(weekStart, log, overrides, programOrResolver) {
  let total = 0;
  for (let i = 0; i < 7; i++) {
    const d = new Date(weekStart);
    d.setDate(d.getDate() + i);
    const program = typeof programOrResolver === "function" ? programOrResolver(d) : programOrResolver;
    const info = resolveSchedule(d, "auto", overrides, program);
    const dayKey = dateKey(d);
    const rec = (log && log[dayKey]) || {};

    for (const slot of program.slots || []) {
      if (NON_CARDIO_SLOTS.includes(slot)) continue;
      const blockValue = info.slots[slot];
      if (!blockValue) continue;
      const block = blocksFor(program, slot)[blockValue];
      const taskId = block && block.cardio && block.cardio.durationTaskId;
      if (!taskId) continue;
      const minutes = rec.numbers && rec.numbers[taskId];
      if (typeof minutes === "number") total += minutes;
    }

    const activities = Array.isArray((overrides && overrides[dayKey] || {}).activities)
      ? overrides[dayKey].activities
      : [];
    for (const a of activities) {
      if (isCardioActivity(a) && typeof a.durationMin === "number") total += a.durationMin;
    }
  }
  return total;
}

/* ------------------------------ confirming ----------------------------------- */

function labelFromSport(sport) {
  if (!sport) return "Workout";
  const spaced = String(sport).replace(/([a-z])([A-Z])/g, "$1 $2");
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

/**
 * The activities[] entry written when a client confirms a matched or extra
 * workout. `name` comes from the cardio type's label, falling back to the
 * sport when no type claims it (an "Other" match). A strength or yoga workout
 * is tagged `kind: <slot>` and named from the slot catalogue, so it never
 * counts as cardio.
 */
export function activityFromWorkout(workout, program, placement) {
  const cardioTypes = Array.isArray(program && program.cardioTypes) ? program.cardioTypes : [];
  const ncSlot = nonCardioSlotFor(workout.sport);
  const type = ncSlot ? null : cardioTypes.find((ct) => Array.isArray(ct.sports) && ct.sports.includes(workout.sport));
  const entry = {
    id: `${workout.vendor}:${workout.vendor_session_id}`,
    name: ncSlot ? STANDARD_SLOTS.find((ss) => ss.id === ncSlot).label : type ? type.label : labelFromSport(workout.sport),
    typeId: type ? type.id : null,
    source: "wearable",
    ...(ncSlot ? { kind: ncSlot } : {}),
    workout: { vendor: workout.vendor, vendorSessionId: workout.vendor_session_id },
  };
  if (workout.duration_minutes != null) entry.durationMin = Number(workout.duration_minutes);
  if (workout.distance_km != null) entry.distanceKm = Number(workout.distance_km);
  if (workout.hr_avg != null) entry.hrAvg = Number(workout.hr_avg);
  if (workout.hr_max != null) entry.hrMax = Number(workout.hr_max);
  // Recorded onto a planned block (strength / yoga OK): `slot` + `block` mark it as
  // that block's session line rather than an extra.
  if (placement && placement.slot) {
    entry.slot = placement.slot;
    if (placement.block) entry.block = placement.block;
  }
  return entry;
}

/** The task a planned cardio block ticks once per session: its first task that is not a number or notes field. */
export function sessionTaskIdFor(block) {
  const t = (block && Array.isArray(block.exercises) ? block.exercises : [])
    .find((e) => e && (e.type || "exercise") !== "number" && e.type !== "notes");
  return t ? t.id : null;
}

/**
 * What confirming a wearable workout into a planned cardio block writes: every
 * result field the block declares and the workout has — duration, distance,
 * average HR, max HR — as `numbers`, plus the session task to tick. A value the
 * client already typed (`existingNumbers`) is kept, field by field.
 */
export function resultWritesFromWorkout(block, workout, existingNumbers) {
  const c = (block && block.cardio) || {};
  const have = existingNumbers || {};
  const map = [
    ["durationTaskId", workout.duration_minutes, false],
    ["distanceTaskId", workout.distance_km, false],
    ["hrAvgTaskId", workout.hr_avg, true],
    ["hrMaxTaskId", workout.hr_max, true],
  ];
  const numbers = {};
  for (const [key, raw, round] of map) {
    const id = c[key];
    if (!id || raw == null || !Number.isFinite(Number(raw)) || !(Number(raw) > 0)) continue;
    if (typeof have[id] === "number") continue;
    numbers[id] = round ? Math.round(Number(raw)) : Number(raw);
  }
  return { numbers, sessionTaskId: sessionTaskIdFor(block) };
}
