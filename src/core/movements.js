// Movement helpers for the client apps. Shared, byte-identical in all four
// client repos. Pure functions: no storage, no network, nothing here changes a
// log. Kept out of engine.js because the Coach app carries a copy of that file.
import { slugify, computeLoadSeries, daysBetween } from "./engine.js";

/* ------------------------ "Getting stronger" chart ------------------------ */

const setsOn = (rec, keys) => keys.flatMap((k) => rec?.loads?.[k] || [])
  .map((e) => (typeof e === "number" ? { w: e, r: null } : e))
  .filter((e) => e && (e.w != null || e.r != null));

/**
 * One movement's chart: kilos for a loaded lift, reps for a bodyweight one.
 *
 * Which one is decided by the LATEST session where a weight was typed: above
 * 0 kg = loaded, all zeros = bodyweight. So pull-ups at 0 kg chart reps, and
 * switch to kilos by themselves the day load is added. A session with the kg
 * box left empty never decides, so one forgotten weight cannot flip a bench
 * press chart. With no weight ever typed, it is a bodyweight movement.
 *
 * In reps mode loaded sessions are left out: reps with and without load are not
 * the same thing. The value is ALL reps of the session, because progress at
 * bodyweight shows there first (8,7,6,6 -> 8,8,7,6 has the same best set).
 * Returns { mode: "kg" | "reps", data, latest }.
 */
export function strengthSeries(log, keys, excludeDate) {
  const days = Object.keys(log || {}).sort().filter((d) => d !== excludeDate)
    .map((d) => ({ d, sets: setsOn(log[d], keys) })).filter((x) => x.sets.length);
  const decides = [...days].reverse().find((x) => x.sets.some((s) => s.w != null));
  if (decides && decides.sets.some((s) => s.w > 0)) {
    return { mode: "kg", data: computeLoadSeries(log, keys, excludeDate), latest: null };
  }
  const data = days
    .filter((x) => !x.sets.some((s) => s.w > 0))
    .map((x) => ({ d: x.d, reps: x.sets.map((s) => s.r).filter((r) => r > 0) }))
    .filter((x) => x.reps.length)
    .map(({ d, reps }) => {
      const [y, m, day] = d.split("-").map(Number);
      return {
        date: d,
        label: new Date(y, m - 1, day).toLocaleDateString(undefined, { day: "numeric", month: "short" }),
        totalReps: reps.reduce((a, b) => a + b, 0),
        sets: reps.length,
        best: Math.max(...reps),
      };
    });
  return { mode: "reps", data, latest: data[data.length - 1] || null };
}

/* ------------------------- names for a typed swap ------------------------- */

// Swaps are matched to their history by NAME, so "Ped Dec" and "Pec Dec" are
// two exercises to the app. Suggesting known names while typing prevents that.

const compact = (s) => slugify(s).replace(/-/g, "");

/**
 * Every movement name this client's app knows, one per spelling: the running
 * programme first (its spelling wins), then names typed before and actually
 * logged, then the pattern library. `last` is the newest earlier log, if any.
 */
export function knownMovements({ log, programNames = [], libraryNames = [], lastByMovement = {} }) {
  const out = new Map();
  const add = (name) => {
    const t = String(name || "").trim();
    const key = compact(t);
    if (key && !out.has(key)) out.set(key, { name: t, last: lastByMovement[slugify(t)] || null });
  };
  programNames.forEach(add);
  Object.keys(log || {}).sort().reverse().forEach((d) => {
    const rec = log[d] || {};
    Object.entries(rec.subs || {}).forEach(([exId, sub]) => {
      if (sub?.name && setsOn(rec, [`${exId}::${slugify(sub.name)}`]).length) add(sub.name);
    });
  });
  libraryNames.forEach(add);
  return [...out.values()];
}

function distance(a, b) {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    row = next;
  }
  return row[b.length];
}

/**
 * Known names that fit what has been typed so far, best first. A name fits when
 * every typed word starts one of its words ("bench barb"), when the letters are
 * the same apart from spaces and hyphens ("pullup"), or when it is a slip away
 * ("ped dec"). Movements with a logged history come before those without.
 */
export function suggestMovements(typed, known, { exclude = [], limit = 5 } = {}) {
  const q = compact(typed);
  if (q.length < 2) return [];
  const words = slugify(typed).split("-");
  const skip = new Set(exclude.map(compact));
  const slips = q.length >= 8 ? 2 : q.length >= 4 ? 1 : 0;
  const rank = (name) => {
    const c = compact(name);
    if (c === q) return 0;
    if (c.startsWith(q)) return 1;
    // The whole name, one slip away, beats a longer name that merely contains
    // the words: "pec deck" means "Pec Dec" before "Reverse pec deck".
    if (slips && distance(q, c) <= slips) return 2;
    const own = slugify(name).split("-");
    if (words.every((w) => own.some((o) => o.startsWith(w)))) return 3;
    if (slips && distance(q, c.slice(0, q.length)) <= slips) return 4;
    return -1;
  };
  return known
    .filter((k) => !skip.has(compact(k.name)))
    .map((k) => ({ ...k, rank: rank(k.name) }))
    .filter((k) => k.rank >= 0)
    .sort((a, b) => a.rank - b.rank || (b.last ? 1 : 0) - (a.last ? 1 : 0)
      || (b.last?.dateObj || 0) - (a.last?.dateObj || 0) || a.name.localeCompare(b.name))
    .slice(0, limit)
    .map(({ name, last }) => ({ name, last }));
}

/**
 * The spelling to save. Only spaces, hyphens and capitals are ever corrected
 * ("pullup" -> "Pull-up"). A name that is merely similar is kept as typed:
 * guessing there could file a new exercise under an old one.
 */
export function canonicalName(typed, known) {
  const t = String(typed || "").trim();
  const q = compact(t);
  return (q && known.find((k) => compact(k.name) === q)?.name) || t;
}

export function lastDoneLabel(last, viewedDate) {
  return last ? `${daysBetween(last.dateObj, viewedDate)}d ago` : "";
}
