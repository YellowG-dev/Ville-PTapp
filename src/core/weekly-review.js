// weekly-review.js — the weekly review on Today and in Progress, as pure functions.
//
// No React, no Supabase, no clock of its own: every function takes what it needs,
// so all of it runs under plain node. The rows come from loadReviews in
// wearables.js. The server stores them for one person only; with no rows every
// function returns nothing and the app behaves exactly as before.
//
// One review is always in one place: the newest is a card on Today until the
// client clears it, or until it is out of date. Every other one is in Progress.
//
// Shared byte-identical by the four client repos.

const text = (v) => (typeof v === "string" ? v.trim() : "");
const list = (v) => (Array.isArray(v) ? v.map(text).filter(Boolean) : []);

/** "2027-01-04" plus n days, as a day key. Counted in UTC, so summer time cannot move it. */
function addDays(key, n) {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/**
 * One stored row as the app shows it, or null when it cannot be shown. Anything
 * missing or of the wrong kind is left out, so a badly written review can be
 * short but never breaks the screen.
 */
function readRow(r, userId) {
  if (!r || (r.user_id !== undefined && r.user_id !== userId)) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(r.week_start || "")) return null;
  const v = r.review && typeof r.review === "object" ? r.review : {};
  const summary = text(v.summary);
  if (!summary) return null;
  const ideas = (Array.isArray(v.ideas) ? v.ideas : [])
    .map((i) => ({ title: text(i && i.title), text: text(i && i.text) }))
    .filter((i) => i.title);
  // `pick.idea` counts from 1, as the client reads it.
  const at = v.pick && Number.isInteger(v.pick.idea) ? v.pick.idea - 1 : -1;
  return {
    week: r.week_start,
    cleared: Boolean(r.cleared_at),
    summary,
    good: list(v.good),
    stand: list(v.stand),
    last: text(v.last),
    ideas,
    pick: ideas[at] ? { title: ideas[at].title, why: text(v.pick.why) } : null,
  };
}

/** Every review that can be shown, newest week first. */
export function readReviews(rows, userId) {
  return (rows || []).map((r) => readRow(r, userId)).filter(Boolean)
    .sort((a, b) => (a.week < b.week ? 1 : a.week > b.week ? -1 : 0));
}

/**
 * The review on top of Today, or null. Only ever the newest. It is written on the
 * Monday after its week and its ideas are for that week, so it is out of date two
 * weeks after its own Monday, cleared or not.
 */
export function cardReview(reviews, todayKey) {
  const r = (reviews || [])[0];
  return r && !r.cleared && todayKey < addDays(r.week, 14) ? r : null;
}

/** The reviews in Progress: all but the one on Today. */
export function pastReviews(reviews, todayKey) {
  const card = cardReview(reviews, todayKey);
  return (reviews || []).filter((r) => r !== card);
}

/** "28 Dec – 3 Jan" */
export function weekLabel(week) {
  const f = (key) => new Date(`${key}T00:00:00Z`)
    .toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
  return `${f(week)} – ${f(addDays(week, 6))}`;
}
