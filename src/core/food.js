// food.js — meals from MyFitnessPal, as pure functions.
//
// No React, no Supabase, no clock of its own: like garmin.js, every function takes
// what it needs, so all of it runs under plain node. The rows come from loadFood in
// wearables.js. The server stores them for one person only; with no rows every
// function returns nothing and the app behaves exactly as before.
//
// THE RULE: what the client typed is never touched. The app may write a number
// only when the field is empty, or when the number in it is one the app itself
// wrote earlier. To tell the two apart, a day keeps what was written for the
// client in `filled`, beside `numbers`:
//
//     numbers: { "nut-cal": 1480 }, filled: { "nut-cal": 1480 }   the app's: may grow with the next meal
//     numbers: { "nut-cal": 1500 }, filled: { "nut-cal": 1480 }   the client's: left alone
//     numbers: { "nut-cal": 1500 }                                the client's: left alone
//
// No rows for a day means "nothing known", never zero: nothing is written, and a
// number written earlier stays.
//
// Shared byte-identical by the four client repos.

/** The task each amount belongs to. Task ids are permanent, so this needs no setting. */
export const FOOD_TASKS = { "nut-cal": "kcal", "nut-pro": "protein_g", "nut-fat": "fat_g", "nut-carb": "carbs_g" };

const isNum = (v) => typeof v === "number" && Number.isFinite(v);

/**
 * The day's meals added up: { "2027-01-05": { meals: 3, numbers: { "nut-cal": 1480, … } } }.
 * Whole numbers, as they are typed. An amount no meal has is left out, never 0.
 * `userId` is a second guard: loadFood already asks for one person's rows.
 */
export function foodByDay(rows, userId) {
  const days = {};
  for (const r of rows || []) {
    if (!r || !r.day || (r.user_id !== undefined && r.user_id !== userId)) continue;
    const d = (days[r.day] ??= { meals: 0, sums: {} });
    d.meals += 1;
    for (const [id, col] of Object.entries(FOOD_TASKS)) {
      if (r[col] === null || r[col] === undefined || !Number.isFinite(Number(r[col]))) continue;
      d.sums[id] = (d.sums[id] ?? 0) + Number(r[col]);
    }
  }
  return Object.fromEntries(Object.entries(days).map(([day, d]) => [day, {
    meals: d.meals,
    numbers: Object.fromEntries(Object.entries(d.sums).map(([id, v]) => [id, Math.round(v)])),
  }]));
}

/** Is the number in this field one the app filled in, still unchanged? */
export function isFilled(rec, id) {
  const v = rec?.numbers?.[id];
  return isNum(v) && rec?.filled?.[id] === v;
}

/** What may be written on a day now: { id: value }. Empty when there is nothing to do. */
export function foodFills(rec, food) {
  const out = {};
  for (const [id, v] of Object.entries(food?.numbers || {})) {
    const now = rec?.numbers?.[id];
    if (now === v) continue;
    if (!isNum(now) || isFilled(rec, id)) out[id] = v;
  }
  return out;
}

/** The day with `fills` written and marked. The same object back when nothing changes. */
export function withFills(rec, fills) {
  const ids = Object.keys(fills || {});
  if (!ids.length) return rec;
  const base = rec || { done: {} };
  return { ...base, numbers: { ...(base.numbers || {}), ...fills }, filled: { ...(base.filled || {}), ...fills } };
}

/**
 * The client changed a field: from now on that number is theirs. Clearing it takes
 * the mark away too, so the field is empty and the next fill may use it again.
 */
export function withoutMark(rec, id) {
  if (!rec?.filled || !(id in rec.filled)) return rec;
  const { [id]: _gone, ...filled } = rec.filled;
  const next = { ...rec, filled };
  if (!Object.keys(filled).length) delete next.filled;
  return next;
}

// Meals are logged on most days. Two days of silence usually means that the phone
// has stopped sending, which nothing else would show.
const QUIET_HOURS = 48;

/** What Settings says: { text, warn }. Null for everyone without meals. */
export function foodLabel(rows, now = Date.now()) {
  const at = Math.max(...(rows || []).map((r) => Date.parse(r?.received_at)).filter(Number.isFinite));
  if (!Number.isFinite(at)) return null;
  const when = new Date(at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  return now - at > QUIET_HOURS * 3600000
    ? { text: `nothing received since ${when}`, warn: true }
    : { text: `last received ${when}`, warn: false };
}
