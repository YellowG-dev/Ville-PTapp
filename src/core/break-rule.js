// break-rule.js — sessions pause by a daily score (Coach-PTapp briefs/break-rule.md).
// Byte-identical in all five repos.
// Pure: a rule from the programme + the day logs → the phase of one day.
// The cases John decided are in test-break-rule.mjs; run that after any change.

const num = (d) => { const [y, m, x] = d.split("-").map(Number); return Date.UTC(y, m - 1, x) / 864e5; };
const str = (n) => new Date(n * 864e5).toISOString().slice(0, 10);

/** The day's score. A "yes" to the extra question at cautionAt or above counts as breakAt. */
export function scoreOf(rule, rec) {
  const v = rec && rec.scales && rec.scales[rule.scaleId];
  if (typeof v !== "number") return null;
  const yes = rule.flag && rec.choices && rec.choices[rule.flag.id] === "yes";
  return yes && v >= rule.cautionAt ? Math.max(v, rule.breakAt) : v;
}

/** The first step after a break: a set logged on one of the rule's own exercises (not a swap), or the button. */
export function firstStepDone(rule, rec, isRuleExercise) {
  if (!rec) return false;
  if (rule.test && rec.choices && rec.choices[rule.test.id]) return true;
  return Object.entries(rec.loads || {}).some(([k, sets]) =>
    !k.includes("::") && isRuleExercise(k) && Array.isArray(sets) && sets.some((s) => s && s.r != null));
}

/** No rule, or nothing paused. Shared and frozen, so a day without a rule costs nothing. */
export const NO_BREAK = Object.freeze({ phase: "none", lastBreak: null, earliest: null, test: null });

/**
 * { phase, lastBreak, earliest, test } for `day`, from every log up to and
 * including it. phase:
 *   none     nothing is paused
 *   caution  a cautionAt score, until a score of releaseAt or lower
 *   break    a breakAt score, until minDays have passed since the LAST one AND
 *            the newest score is releaseAt or lower. No score releases nothing.
 *   ease     the break is over; the last slots wait for the first step and then
 *            a score of releaseAt or lower on a LATER day
 */
export function breakState(rule, log, day, isRuleExercise) {
  return breakStates(rule, log, [day], isRuleExercise)[day];
}

/**
 * The same for many days in ONE pass over the log: { [day]: state }.
 * `isRuleExercise(id, day)` also gets the day the set was logged, because the
 * exercise is looked up in the programme in force on that day.
 */
export function breakStates(rule, log, days, isRuleExercise = () => false) {
  const out = {};
  if (!rule) { for (const d of days) out[d] = NO_BREAK; return out; }
  let phase = "none", last = null, lastBreak = null, test = null;
  const settle = (d) => {
    if (phase === "break" && last <= rule.releaseAt && num(d) - num(lastBreak) >= rule.minDays) { phase = "ease"; test = null; }
  };
  const read = (d) => {
    settle(str(num(d) - 1));
    const s = scoreOf(rule, log[d]);
    if (s !== null) {
      last = s;
      if (s >= rule.breakAt) { phase = "break"; lastBreak = d; }
      else if (phase === "ease" && test && d > test && s <= rule.releaseAt) phase = "none";
      else if (phase === "none" && s >= rule.cautionAt) phase = "caution";
      else if (phase === "caution" && s <= rule.releaseAt) phase = "none";
    }
    settle(d);
    if (phase === "ease" && !test && firstStepDone(rule, log[d], (id) => isRuleExercise(id, d))) test = d;
  };
  const logged = Object.keys(log || {}).sort();
  let i = 0;
  for (const day of [...new Set(days)].sort()) {
    while (i < logged.length && logged[i] <= day) { read(logged[i]); i += 1; }
    settle(day);
    out[day] = { phase, lastBreak, earliest: phase === "break" ? str(num(lastBreak) + rule.minDays) : null, test };
  }
  return out;
}

/**
 * What to show for a day. Today and past days: the state itself. A day still to
 * come shows a break only before the earliest release date; after that nobody
 * knows yet, and the app does not guess.
 */
export function shownBreak(state, day, todayKey) {
  if (!state || day <= todayKey) return state || NO_BREAK;
  return state.phase === "break" && day < state.earliest ? state : NO_BREAK;
}
