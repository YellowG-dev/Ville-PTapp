// garmin.js — what the app shows from Garmin, as pure functions.
//
// No React, no Supabase, no clock: every function takes the rows and the day it
// needs, like cardio.js, so all of it runs under plain node. The rows come from
// loadGarminData in wearables.js, and only one person has any. With no rows each
// function returns null or an empty list, and the app shows nothing.
//
// One number has one owner (John, 28 Dec 2026). The client's log says what
// counts as done, Oura owns recovery and steps, Garmin owns how hard a session
// was and how fit he is. Nothing here writes to the log.
//
// Shared byte-identical by the four client repos and Coach.

import { dateKey, getWeekMonday } from "./dates.js";

const ZONES = [1, 2, 3, 4, 5];
const dayDate = (day) => new Date(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10)));
const addDays = (day, n) => {
  const d = dayDate(day);
  d.setDate(d.getDate() + n);
  return dateKey(d);
};
const shortDay = (day) => dayDate(day).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
// null, undefined and "" are "no reading"; Number(null) would make them 0.
const num = (v) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));

/* --------------------------------- zones ----------------------------------- */

/**
 * The zones in force on `day`: { Z1: { lo, hi }, … Z5 }, or null when Garmin had
 * none yet. Garmin stores where each zone starts and the sync adds a row when
 * that changes, so an old session keeps the zones it was done under. The top of
 * a zone is one beat under the next; the top of Zone 5 is the max heart rate.
 */
export function zonesOn(rows, day) {
  const row = (rows || []).filter((r) => r && r.from_day <= day).sort((a, b) => (a.from_day < b.from_day ? 1 : -1))[0];
  if (!row) return null;
  const lo = ZONES.map((n) => num(row[`z${n}`]));
  if (lo.some((v, i) => v === null || (i > 0 && v <= lo[i - 1]))) return null;
  const max = num(row.max_hr);
  return Object.fromEntries(ZONES.map((n, i) => [
    `Z${n}`, { lo: lo[i], hi: i < 4 ? lo[i + 1] - 1 : max !== null && max > lo[4] ? max : null },
  ]));
}

/* --------------------------------- VO2max ---------------------------------- */

/**
 * VO2max over time: the values typed into the log up to the day before Garmin's
 * first own reading, then Garmin's only. `t` is a timestamp, because the
 * readings are weeks apart and an even spacing would bend the trend.
 */
export function vo2Points(rows, log, logId) {
  const garmin = (rows || [])
    .filter((r) => r && r.day && num(r.value) !== null)
    .map((r) => ({ day: r.day, value: Math.round(num(r.value) * 10) / 10, from: "garmin" }));
  if (!garmin.length) return [];
  const first = garmin.reduce((m, r) => (r.day < m ? r.day : m), garmin[0].day);
  const typed = logId
    ? Object.keys(log || {})
      .filter((day) => day < first && num(log[day]?.numbers?.[logId]) !== null)
      .map((day) => ({ day, value: num(log[day].numbers[logId]), from: "log" }))
    : [];
  return [...typed, ...garmin]
    .sort((a, b) => (a.day < b.day ? -1 : 1))
    .map((p) => ({ ...p, t: +dayDate(p.day), label: shortDay(p.day) }));
}

/* ------------------------------- Body Battery ------------------------------ */

/**
 * Body Battery's low and high per day beside Oura's readiness, both 0–100 and
 * never merged: two devices, two opinions. At least a week and at most `limit`
 * days, ending on `today`. A day without a reading is empty, never zero.
 */
export function batterySeries(days, recoverySeries, today, limit = 30) {
  const byDay = new Map((days || []).filter((d) => d && num(d.battery_high) !== null).map((d) => [d.day, d]));
  if (!byDay.size) return [];
  const ready = new Map((recoverySeries || []).map((r) => [r.day, r.readiness]));
  const first = [...byDay.keys()].sort()[0];
  const earliest = addDays(today, 1 - limit);
  const week = addDays(today, -6);
  let day = first < earliest ? earliest : first > week ? week : first;
  const out = [];
  for (; day <= today; day = addDays(day, 1)) {
    const b = byDay.get(day);
    const high = b ? num(b.battery_high) : null;
    const low = b ? num(b.battery_low) : null;
    out.push({
      day, label: shortDay(day), high, low,
      battery: high !== null && low !== null ? [low, high] : null,
      readiness: num(ready.get(day)),
    });
  }
  return out.some((r) => r.battery) ? out : [];
}

/* ------------------------------ zone minutes ------------------------------- */

// Garmin's own sport names. Strength and yoga are logged but are never cardio
// (NON_CARDIO_SLOTS in program-schema.js).
export const GARMIN_NOT_CARDIO = ["strength_training", "yoga", "pilates"];

/**
 * Minutes in each heart rate zone per week (Monday first), from the week of the
 * first Garmin session and at most `weeks` back. A week in between without
 * cardio is a real zero. Garmin counted the seconds under the zones it had on
 * the day, so changing zones never rewrites an old week.
 */
export function weeklyZoneMinutes(workouts, today, weeks = 12) {
  const rows = (workouts || []).filter((w) => w && w.day && w.day <= today);
  if (!rows.length) return [];
  const monday = (day) => dateKey(getWeekMonday(dayDate(day)));
  const secs = new Map();
  let first = monday(today);
  for (const w of rows) {
    const wk = monday(w.day);
    if (wk < first) first = wk;
    if (GARMIN_NOT_CARDIO.includes(w.sport)) continue;
    const s = secs.get(wk) || [0, 0, 0, 0, 0];
    ZONES.forEach((n, i) => { s[i] += num(w[`zone${n}_seconds`]) || 0; });
    secs.set(wk, s);
  }
  const out = [];
  const earliest = addDays(monday(today), -7 * (weeks - 1));
  for (let wk = first < earliest ? earliest : first; wk <= today; wk = addDays(wk, 7)) {
    const s = secs.get(wk) || [0, 0, 0, 0, 0];
    out.push({
      week: wk, label: shortDay(wk),
      ...Object.fromEntries(ZONES.map((n, i) => [`Z${n}`, Math.round(s[i] / 60)])),
      total: Math.round(s.reduce((a, b) => a + b, 0) / 60),
    });
  }
  return out.some((w) => w.total > 0) ? out : [];
}
