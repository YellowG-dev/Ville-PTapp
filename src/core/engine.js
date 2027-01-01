import { getISOWeek, dateKey, daysBetween } from "./dates.js";
import { breakStates, NO_BREAK } from "./break-rule.js";

/**
 * The engine. Knows how a training app WORKS; knows nothing about any
 * particular person's program.
 *
 * Every function takes a `program` object as its last argument. Swap the
 * program, get a different app — same scheduling, same history maths, same
 * override system.
 *
 * The four date-bearing functions — resolveSchedule, resolveTesting,
 * buildSections and buildHistoryRows — also accept a RESOLVER in that
 * position: a function (date) -> program. That is how a past day is scored
 * against the programme version that was in force when it was logged, rather
 * than against whatever is running today. An object argument behaves exactly
 * as it always has, so every existing caller is untouched.
 *
 * v2 additions, all opt-in via program data so existing programs behave
 * exactly as before:
 *   - skip days        overrides[day].skip = "sick" | "travel" | "injured"
 *   - choice tasks     type: "choice" + options -> rec.choices[id]
 *   - number targets   type: "number" + target/direction -> met / missed
 *   - bpm zones        task.pctMin/pctMax + opts.hrMax -> "(158-166 bpm)"
 *   - testing schedule program.testing -> a section that appears when due
 *   - deload hint      program.deloadWave -> SUGGESTS a deload week; it never
 *                      switches one on. The user's weekly toggle decides.
 *   - break rule       program.breakRule -> tasks marked `paused`: left out of
 *                      every count, neither done nor missed
 */

/* --------------------------------- Skips --------------------------------- */

export const SKIP_REASONS = [
  { value: "sick", label: "Sick" },
  { value: "travel", label: "Travel" },
  { value: "injured", label: "Injured" },
];

const SKIP_LABEL = Object.fromEntries(SKIP_REASONS.map((r) => [r.value, r.label]));

export function skipLabel(reason) {
  return SKIP_LABEL[reason] || null;
}

/* ------------------------------- Scheduling ------------------------------ */

/**
 * What is actually happening on a given date, after per-day overrides.
 *
 * Overrides are keyed 'YYYY-MM-DD'. A key being PRESENT (even set to null)
 * means "the user moved or cleared this", which is why hasOwnProperty is used
 * rather than a truthiness check — clearing a session must beat the template.
 *
 * A skip clears every scheduled slot but NOT extra activities: extras logged on
 * a sick/travel/injured day still show and still count toward the weekly
 * cardio total (decided 1 Oct 2026). A skip day with extras is still not a
 * training day — `isTrainingDay` is computed from slots only when `skip` is
 * set. Nothing is erased: `scheduled` still reports the cleared slots, so
 * unsetting the skip restores the day exactly.
 */
export function resolveSchedule(date, weekOverride, overrides, programOrFn) {
  // `programOrFn` may be a resolver: (date) -> program. A day must be scored
  // against the programme in force on THAT date, not the one running today.
  // Passing a plain object behaves exactly as before.
  const program = typeof programOrFn === "function" ? programOrFn(date) : programOrFn;
  const auto = getISOWeek(date) % 2 === 0 ? "A" : "B";
  const weekType = weekOverride === "auto" ? auto : weekOverride;
  const key = dateKey(date);

  // program.startDate ("YYYY-MM-DD", optional): before it the default week is
  // empty, so a new client's Calendar starts on day one. Overrides still
  // apply. Programs without startDate behave exactly as before.
  const beforeStart = typeof program.startDate === "string" && key < program.startDate;
  const base = beforeStart ? {} : (program.schedule[weekType] || {})[date.getDay()] || {};
  const ov = (overrides && overrides[key]) || {};

  const skip = typeof ov.skip === "string" && SKIP_LABEL[ov.skip] ? ov.skip : null;

  // The weekly deload toggle writes `deload` onto all 7 days of that week.
  // null = never set, so the caller's own setting applies.
  const deload = typeof ov.deload === "boolean" ? ov.deload : null;

  const slots = {};
  const moved = {};
  const scheduled = {};
  for (const slotName of program.slots) {
    const isOverridden = Object.prototype.hasOwnProperty.call(ov, slotName);
    const value = isOverridden ? ov[slotName] || null : base[slotName] || null;
    scheduled[slotName] = value;
    slots[slotName] = skip ? null : value;
    moved[slotName] = isOverridden;
  }

  const allActivities = Array.isArray(ov.activities) ? ov.activities : [];
  // An entry with a `slot` is a wearable session recorded onto a planned block
  // (a strength or yoga OK): shown inside that block's card, never an extra, so
  // it makes no "Extra Activity" section and no tick.
  const activities = allActivities.filter((a) => !(a && a.slot));
  const sessions = allActivities.filter((a) => a && a.slot);
  const note = ov.note !== undefined ? ov.note : base.note || null;

  return {
    weekType,
    slots,
    scheduled,
    moved,
    note,
    skip,
    deload,
    skipLabel: skipLabel(skip),
    activities,
    sessions,
    allActivities,
    anyMoved: Object.values(moved).some(Boolean) || allActivities.length > 0 || Boolean(skip),
    isTrainingDay: skip
      ? Object.values(slots).some(Boolean)
      : Object.values(slots).some(Boolean) || activities.length > 0,
  };
}

/* --------------------------------- Wave ---------------------------------- */

/**
 * Does the wave SUGGEST this week as a deload?
 *
 * Suggestion only — it never turns a deload on. That is the user's weekly
 * toggle, stored per day in overrides. The calendar draws a dashed outline on
 * suggested weeks; the user decides whether to take it. Deloading is a
 * response to how the last three weeks actually went, and a calendar cannot
 * know that.
 *
 *   program.deloadWave = { anchor: Date, cycleWeeks: 4, deloadWeek: 3 }
 *
 * `deloadWeek` is zero-based within the cycle: 3 = the fourth week.
 */
export function suggestDeloadWeek(date, program) {
  const wave = program && program.deloadWave;
  if (!wave || !wave.anchor) return false;
  const waveAnchor = toDate(wave.anchor);
  if (!waveAnchor) return false;
  const mondayOf = (d) => {
    const dow = (d.getDay() + 6) % 7;
    const m = new Date(d);
    m.setDate(m.getDate() - dow);
    return m;
  };
  const diff = daysBetween(mondayOf(waveAnchor), mondayOf(date));
  if (diff < 0) return false;
  const cycle = wave.cycleWeeks || 4;
  const target = wave.deloadWeek != null ? wave.deloadWeek : cycle - 1;
  return Math.floor(diff / 7) % cycle === target;
}


/* --------------------------------- Anchors -------------------------------- */

/**
 * Program anchors are declared as ISO date strings ("2026-09-06"), because a
 * program has to survive being stored as JSON and pasted back in. Date objects
 * are still accepted so nothing breaks if one turns up.
 *
 * Parsed as a LOCAL date on purpose. new Date("2026-09-06") is midnight UTC,
 * which is the previous calendar day in the Americas and the same day here —
 * a bug that would appear only for some users, and only sometimes. Everything
 * else in this engine compares local year/month/day, so anchors must too.
 */
function toDate(value) {
  if (!value) return null;
  if (value instanceof Date) return isNaN(value.getTime()) ? null : value;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value));
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return isNaN(d.getTime()) ? null : d;
}

/* -------------------------------- Testing -------------------------------- */

/**
 * Periodic tests (InBody, VO2max, ...), declared per program:
 *
 *   program.testing = {
 *     key: "testing", cat: "testing", title: "Testing & Metrics",
 *     items: [{ id, label, anchor: Date, everyDays: 56, tasks: [...] }],
 *   }
 *
 * A test moves off its calculated day the same way a session does:
 * overrides[day]["test:<id>"] = true | false.
 */
export function resolveTesting(date, overrides, programOrFn) {
  // Accepts a resolver, like resolveSchedule — see the note there.
  const program = typeof programOrFn === "function" ? programOrFn(date) : programOrFn;
  const spec = program && program.testing;
  if (!spec || !Array.isArray(spec.items)) return [];
  const ov = (overrides && overrides[dateKey(date)]) || {};
  return spec.items.map((item) => {
    const ovKey = `test:${item.id}`;
    const isOverridden = Object.prototype.hasOwnProperty.call(ov, ovKey);
    let auto = false;
    const itemAnchor = toDate(item.anchor);
    if (itemAnchor && item.everyDays) {
      const diff = daysBetween(itemAnchor, date);
      auto = diff >= 0 && diff % item.everyDays === 0;
    }
    return {
      id: item.id,
      ovKey,
      label: item.label,
      tasks: item.tasks || [],
      due: isOverridden ? Boolean(ov[ovKey]) : auto,
      moved: isOverridden,
    };
  });
}

/* -------------------------------- Zones ---------------------------------- */

/** "4 min @ 90-95% HRmax" + hrMax 175 -> "... (158-166 bpm)" */
export function withBpm(presc, pctMin, pctMax, hrMax) {
  if (pctMin == null || !hrMax) return presc;
  const lo = Math.round((hrMax * pctMin) / 100);
  const hi = Math.round((hrMax * (pctMax != null ? pctMax : pctMin)) / 100);
  return presc + " (" + lo + "\u2013" + hi + " bpm)";
}

/**
 * The same for a programme whose zones come from the client's watch:
 * `zones: ["Z3", "Z4"]` on the exercise becomes "(140–156 bpm)", from the bottom
 * of the first to the top of the last. An exercise without `zones` keeps its
 * percentages. Zones not known yet: no bpm, never a guess.
 */
function prescWithBpm(presc, e, opt) {
  if (!opt.fromWatch || !Array.isArray(e.zones) || !e.zones.length) return withBpm(presc, e.pctMin, e.pctMax, opt.hrMax);
  const w = opt.watchZones || {};
  const lo = w[e.zones[0]] && w[e.zones[0]].lo;
  const hi = w[e.zones[e.zones.length - 1]] && w[e.zones[e.zones.length - 1]].hi;
  return lo && hi ? presc + " (" + lo + "\u2013" + hi + " bpm)" : presc;
}

/* ------------------------------- Break rule ------------------------------- */

const patternsOf = new WeakMap(); // programme -> Map(exercise id -> pattern)

function patternIn(program, id) {
  if (!program) return null;
  let m = patternsOf.get(program);
  if (!m) {
    m = new Map();
    for (const group of Object.values(program.blocks || {})) {
      for (const block of Object.values(group || {})) {
        for (const e of (block && block.exercises) || []) if (e.pattern && !m.has(e.id)) m.set(e.id, e.pattern);
      }
    }
    patternsOf.set(program, m);
  }
  return m.get(id) || null;
}

/**
 * The break state (break-rule.js) of each day in `days`: { [day]: state }.
 *
 * The rule is the one in the programme in force on THAT day; the scores are all
 * of `scoreLog` up to it, so a break holds across a change of programme. One
 * pass over the log per rule. `programOrFn`: an object or a resolver.
 */
export function breakStatesFor(days, scoreLog, programOrFn) {
  const memo = new Map();
  const programOn = (day) => {
    if (typeof programOrFn !== "function") return programOrFn;
    if (!memo.has(day)) {
      const [y, m, d] = day.split("-").map(Number);
      memo.set(day, programOrFn(new Date(y, m - 1, d)));
    }
    return memo.get(day);
  };
  const out = {};
  const daysByRule = new Map();
  for (const day of days) {
    const p = programOn(day);
    const rule = p && p.breakRule;
    if (!rule) { out[day] = NO_BREAK; continue; }
    if (!daysByRule.has(rule)) daysByRule.set(rule, []);
    daysByRule.get(rule).push(day);
  }
  daysByRule.forEach((ds, rule) => {
    const patterns = rule.patterns || [];
    Object.assign(out, breakStates(rule, scoreLog, ds, (id, day) => patterns.includes(patternIn(programOn(day), id))));
  });
  return out;
}

/** Which slots, blocks ("slot/key") and patterns a phase puts on a break. */
function breakCover(rule, phase) {
  if (!rule || !phase || phase === "none") return null;
  const first = phase === "break";
  return {
    slots: (first ? rule.breakSlots : rule.lastSlots) || [],
    blocks: (first ? rule.breakBlocks : rule.lastBlocks) || [],
    patterns: (first && rule.patterns) || [],
    notes: (rule.notes && rule.notes[phase]) || {},
  };
}

/**
 * `paused: true` on each task the rule covers that is not done. Doing it anyway,
 * or swapping it, makes it done, so it un-pauses by itself. A section whose
 * countable tasks are all paused is paused too. `breakNote` is the rule's own
 * text for the session, paused or not.
 */
function pauseSection(section, slotName, value, cover, record) {
  const at = slotName + "/" + value;
  const whole = cover.slots.includes(slotName) || cover.blocks.includes(at);
  const tasks = section.tasks.map((t) => {
    const covered = whole || (section.cat === "strength" && t.pattern && cover.patterns.includes(t.pattern));
    return covered && !isTaskDone(t, record) ? { ...t, paused: true } : t;
  });
  const countable = tasks.filter(isCountable);
  return {
    ...section,
    tasks,
    ...(countable.length && countable.every((t) => t.paused) ? { paused: true } : {}),
    ...(cover.notes[at] ? { breakNote: cover.notes[at] } : {}),
  };
}

/* ------------------------------- Sections -------------------------------- */

function mapTask(e, opt) {
  const gentler = opt.gentler;
  const presc = gentler && e.gentlerPresc ? e.gentlerPresc : e.presc;
  return {
    id: e.id,
    name: e.name,
    presc: prescWithBpm(presc, e, opt),
    detail: e.detail || null,
    video: e.video || null,
    pattern: e.pattern || null,
    altName: e.altName || null,
    altVideo: e.altVideo || null,
    sets: e.sets != null ? (gentler ? Math.max(1, e.sets - 1) : e.sets) : null,
    type: e.type || "exercise",
    unit: e.unit || null,
    target: e.target != null ? e.target : null,
    direction: e.direction || null,
    options: e.options || null,
    // A choice task with `multi: true` lets several options be picked. They are
    // stored as ONE comma-joined string ("nightly,cooldown") so every existing
    // reader — isTaskDone, history, the coach dashboard — still sees a string.
    multi: e.multi === true,
    countId: e.countId || null,
    countUnit: e.countUnit || null,
    countLabel: e.countLabel || null,
    zeroOption: e.zeroOption || null,
    scale: e.scale || null,
    // Only a daily task that declares it carries `auto` (see stepsAutoTicks);
    // every other task maps exactly as before, with no new key.
    ...(e.auto ? { auto: e.auto } : {}),
  };
}

/** Ids of the tasks a planned block's `cardio.*TaskId` fields name: duration, distance, average and max HR. */
export const CARDIO_RESULT_KEYS = ["durationTaskId", "distanceTaskId", "hrAvgTaskId", "hrMaxTaskId"];

/**
 * One tick per planned cardio session. Tasks a block's `cardio.*TaskId` fields
 * name are RESULT FIELDS: shown and editable, never counted (`resultField`).
 * The block's session task — the first task that is not a number or notes
 * field, e.g. `run-long` — is the one countable item. When the block declares
 * a `durationTaskId` it is also done once a duration is logged (`viaTaskId`),
 * unless the client has explicitly un-ticked it (`done[id] === false`).
 * Blocks without a `cardio` declaration are untouched.
 */
function markCardioTasks(block, tasks) {
  const c = block && block.cardio;
  if (!c || typeof c !== "object") return tasks;
  const ids = CARDIO_RESULT_KEYS.map((k) => c[k]).filter((v) => typeof v === "string");
  if (!ids.length) return tasks;
  const session = tasks.find((t) => t.type !== "number" && t.type !== "notes");
  return tasks.map((t) => {
    if (ids.includes(t.id) && t.type === "number") return { ...t, resultField: true };
    if (session && t === session && typeof c.durationTaskId === "string") return { ...t, viaTaskId: c.durationTaskId };
    return t;
  });
}

/**
 * The day's task list.
 *
 *   1. skip notice      — if the day is marked sick / travel / injured
 *   2. scheduled slots  — whatever the template or an override put here
 *   3. extra activities — things added ad hoc from the Calendar
 *   4. daily sections   — mobility, checks, nutrition: every day regardless
 *   5. due tests        — only when due, or already logged for that day
 *
 * Daily sections survive a skip: mobility, checks and nutrition still apply
 * when you are ill. Only training is removed.
 *
 * `opts.breakPhase` is the day's phase from breakStatesFor(). With it, and a
 * `breakRule` in the programme, the scheduled slots carry `paused` and
 * `breakNote` (see pauseSection). Extras, daily sections and tests never do.
 */
export function buildSections(date, opts, programOrFn) {
  // Accepts a resolver, like resolveSchedule — see the note there. Resolved
  // once here, so the resolveSchedule and resolveTesting calls below are
  // handed the same programme object this day was built from.
  const program = typeof programOrFn === "function" ? programOrFn(date) : programOrFn;
  const o = opts || {};
  const gentler = Boolean(o.gentler);
  const overrides = o.overrides || {};
  const hrMax = o.hrMax != null ? o.hrMax : null;
  const record = o.record || null;
  const weekType = o.weekType || "A";

  const info = resolveSchedule(date, weekType, overrides, program);
  // An explicit weekly toggle beats whatever the caller passed in.
  const isGentler = info.deload != null ? info.deload : gentler;
  const sections = [];
  const opt = {
    gentler: isGentler, hrMax: hrMax,
    fromWatch: program.hrZonesSource === "garmin", watchZones: o.watchZones || null,
  };

  if (info.skip) {
    // Extras are no longer cleared by a skip, so only scheduled slots count.
    const cleared = program.slots.filter((s) => info.scheduled[s]).length;
    sections.push({
      key: "skip",
      cat: "rest",
      title: info.skipLabel + " day",
      subtitle: cleared
        ? "Training cleared — " + cleared + " session" + (cleared === 1 ? "" : "s") +
          " removed. Your streak pauses rather than breaks."
        : "Training cleared. Your streak pauses rather than breaks.",
      tasks: [],
      skip: info.skip,
    });
  } else if (!info.isTrainingDay) {
    sections.push({
      key: "rest",
      cat: "rest",
      title: program.restLabel || "Rest Day",
      subtitle: info.note || program.restSubtitle || null,
      tasks: [],
    });
  }

  const cover = breakCover(program.breakRule, o.breakPhase);
  for (const slotName of program.slots) {
    const value = info.slots[slotName];
    if (!value) continue;
    const block = program.blocks[slotName] && program.blocks[slotName][value];
    if (!block) continue;
    const section = {
      key: slotName,
      cat: block.cat || slotName,
      noGym: Boolean(block.noGym),
      title: block.label,
      subtitle: isGentler ? block.gentlerNote || program.gentlerNote : block.subtitle || null,
      tasks: markCardioTasks(block, block.exercises.map((e) => mapTask(e, opt))),
    };
    sections.push(cover ? pauseSection(section, slotName, value, cover, record) : section);
  }

  if (info.activities.length) {
    sections.push({
      key: "activity",
      cat: "activity",
      title: "Extra Activity",
      subtitle: "Added from Calendar",
      tasks: info.activities.map((a) => ({
        id: "act-" + a.id,
        name: a.name,
        presc: "Logged activity",
        type: "exercise",
      })),
    });
  }

  for (const daily of program.daily || []) {
    if (daily.dayOfWeek != null && daily.dayOfWeek !== date.getDay()) continue;
    // A daily section may declare `byDayType: { training, rest }` when its
    // content differs on training and rest days — nutrition targets, for
    // instance. Everything declared on the section itself still applies; the
    // variant only overrides what it names. Closures used to do this job and
    // are gone deliberately: a program must be plain data to be stored and
    // validated outside the app.
    const variant = daily.byDayType
      ? (info.isTrainingDay ? daily.byDayType.training : daily.byDayType.rest) || {}
      : {};
    const tasks = variant.tasks || daily.tasks || [];
    const title = variant.title != null ? variant.title : daily.title;
    const subtitle = variant.subtitle != null ? variant.subtitle : daily.subtitle;
    sections.push({
      key: daily.key,
      cat: daily.cat,
      title: title,
      subtitle: subtitle || null,
      tasks: tasks.map((e) => mapTask(e, opt)),
    });
  }

  const tests = resolveTesting(date, overrides, program);
  const show = tests.filter(
    (t) => t.due || (record && t.tasks.some((task) => isTaskDone(mapTask(task, opt), record)))
  );
  if (show.length) {
    const spec = program.testing;
    const due = show.filter((t) => t.due);
    sections.push({
      key: spec.key || "testing",
      cat: spec.cat || "testing",
      title: spec.title || "Testing & Metrics",
      subtitle: due.length
        ? "Due today — " + due.map((t) => t.label).join(" + ")
        : "Already logged for this day",
      tasks: show.flatMap((t) => t.tasks.map((e) => mapTask(e, opt))),
    });
  }

  return sections;
}

/* ---------------------------- Completion rules --------------------------- */

/**
 * One place that decides whether a task counts as done. Every other
 * completion figure in the app — the ring, history, streaks — routes through
 * here, so they can never disagree with each other.
 */
export function isTaskDone(task, rec) {
  if (!rec) return false;
  switch (task.type) {
    case "notes":
      return false; // a journal field, never counted
    case "scale":
      return rec.scales?.[task.id] != null;
    case "number":
      return typeof rec.numbers?.[task.id] === "number";
    case "choice":
      return typeof rec.choices?.[task.id] === "string";
    default:
      if (task.viaTaskId && rec.done?.[task.id] === undefined && typeof rec.numbers?.[task.viaTaskId] === "number") return true;
      return Boolean(rec.done?.[task.id]) || Boolean(rec.subs?.[task.id]?.name);
  }
}

/** Did a number task meet its target? null when there is no target or no value. */
export function targetMet(task, rec) {
  if (task.type !== "number" || task.target == null || !task.direction) return null;
  const v = rec?.numbers?.[task.id];
  if (typeof v !== "number") return null;
  return task.direction === "under" ? v <= task.target : v >= task.target;
}

/**
 * Steps auto-tick (decided 7 Oct 2026, D11). The ids of the tasks in `sections`
 * — a buildSections() result for one day — that the day's step count ticks:
 * every task with `auto.source === "steps"` whose `min` is met, and only when
 * the day's log has never recorded that task (`rec.done[id] === undefined`).
 *
 * That last rule is what keeps a manual un-tick: toggleTask writes `false`, so
 * a task the client un-ticked is never re-ticked, and a `true` is left alone.
 * The same "transition only" idea as the strength auto-tick. It never returns a
 * task to un-tick. `steps` that is not a finite number means "unknown", never 0.
 */
export function stepsAutoTicks(sections, rec, steps) {
  if (typeof steps !== "number" || !Number.isFinite(steps)) return [];
  const out = [];
  for (const sec of sections || []) {
    for (const task of (sec && sec.tasks) || []) {
      const a = task && task.auto;
      if (!a || a.source !== "steps" || typeof a.min !== "number") continue;
      if (steps < a.min) continue;
      if (rec?.done?.[task.id] !== undefined) continue;
      if (!out.includes(task.id)) out.push(task.id);
    }
  }
  return out;
}

const isCountable = (t) => t.type !== "notes" && !t.resultField;

/**
 * Tasks that count toward the day's percentage — notes, cardio result fields and
 * tasks on a break are excluded.
 */
export function countableTasks(sections) {
  return sections.flatMap((s) => s.tasks).filter((t) => isCountable(t) && !t.paused);
}

/* ------------------------------- History --------------------------------- */

/**
 * One row per logged day, rebuilding that day's actual task list so old
 * percentages stay correct even after the program changes.
 *
 * `opts.scoreLog` is where the break rule reads its scores (default: `log`). A
 * caller that hands over only part of a person's days must pass the full log
 * here, or a break that began outside that part is lost.
 */
export function buildHistoryRows(log, overrides, program, opts) {
  // `program` may be a resolver: (date) -> program. Every day is then scored
  // against the version in force on that day, which is the whole point —
  // a day logged under Block 1 must not be re-scored against Block 2.
  const programFor = typeof program === "function" ? program : () => program;
  const breaks = breakStatesFor(Object.keys(log), (opts && opts.scoreLog) || log, program);
  return Object.keys(log)
    .sort()
    .map((dstr) => {
      const parts = dstr.split("-").map(Number);
      const dateObj = new Date(parts[0], parts[1] - 1, parts[2]);
      const rec = log[dstr] || {};
      const weekType = rec.weekType || (getISOWeek(dateObj) % 2 === 0 ? "A" : "B");
      const gentler = Boolean(rec.gentler);
      const hrMax = rec.hrMax != null ? rec.hrMax : null;
      const p = programFor(dateObj);

      const sections = buildSections(
        dateObj,
        { weekType: weekType, gentler: gentler, overrides: overrides, hrMax: hrMax, record: rec, breakPhase: breaks[dstr].phase },
        p
      );

      const byCat = {};
      let total = 0;
      let doneCount = 0;
      for (const sec of sections) {
        if (!sec.tasks.length || sec.paused) continue;
        if (!byCat[sec.cat]) byCat[sec.cat] = { total: 0, done: 0 };
        for (const task of sec.tasks) {
          if (!isCountable(task) || task.paused) continue;
          byCat[sec.cat].total += 1;
          total += 1;
          if (isTaskDone(task, rec)) {
            byCat[sec.cat].done += 1;
            doneCount += 1;
          }
        }
      }

      const info = resolveSchedule(dateObj, weekType, overrides, p);

      return {
        date: dstr,
        dateObj: dateObj,
        total: total,
        doneCount: doneCount,
        pct: total ? doneCount / total : 0,
        byCat: byCat,
        scales: rec.scales || {},
        numbers: rec.numbers || {},
        choices: rec.choices || {},
        done: rec.done || {},
        isTrainingDay: info.isTrainingDay,
        skip: info.skip,
        gentler: info.deload != null ? info.deload : gentler,
      };
    });
}

/**
 * Rolling average of any tracked value.
 *
 *   scales  — 1-5 subjective ratings (energy, symptoms)
 *   numbers — measured values (bodyweight kg, hours slept, units of alcohol)
 *   done    — booleans, reported as a rolling hit rate (step target met)
 */
export function computeSeries(rows, id, options) {
  const opt = options || {};
  const bucket = opt.bucket || "scales";
  const windowDays = opt.windowDays || 7;
  if (bucket === "done") return computeRateSeries(rows, id, windowDays);

  const byDate = {};
  rows.forEach((r) => {
    const v = r[bucket]?.[id];
    if (typeof v === "number") byDate[r.date] = v;
  });

  return rows
    .filter((r) => typeof r[bucket]?.[id] === "number")
    .map((r) => {
      let sum = 0;
      let count = 0;
      for (let i = 0; i < windowDays; i++) {
        const d = new Date(r.dateObj);
        d.setDate(d.getDate() - i);
        const v = byDate[dateKey(d)];
        if (v != null) {
          sum += v;
          count += 1;
        }
      }
      return {
        date: r.date,
        label: r.dateObj.toLocaleDateString(undefined, { day: "numeric", month: "short" }),
        value: r[bucket][id],
        avg: count ? Math.round((sum / count) * 10) / 10 : null,
      };
    });
}

/** Rolling hit-rate (%) of a boolean checkbox, e.g. the daily step target. */
export function computeRateSeries(rows, id, windowDays) {
  const w = windowDays || 7;
  const byDate = {};
  rows.forEach((r) => (byDate[r.date] = Boolean(r.done?.[id])));
  return rows.map((r) => {
    let hits = 0;
    let count = 0;
    for (let i = 0; i < w; i++) {
      const d = new Date(r.dateObj);
      d.setDate(d.getDate() - i);
      const k = dateKey(d);
      if (Object.prototype.hasOwnProperty.call(byDate, k)) {
        count += 1;
        if (byDate[k]) hits += 1;
      }
    }
    return {
      date: r.date,
      label: r.dateObj.toLocaleDateString(undefined, { day: "numeric", month: "short" }),
      value: byDate[r.date] ? 1 : 0,
      avg: count ? Math.round((hits / count) * 100) : null,
    };
  });
}

/**
 * Rolling SUM over a window — the right shape when the weekly total is the
 * meaningful figure rather than the daily average. Days with no value count
 * as zero, deliberately: a day with nothing logged is a day with none.
 */
export function computeRollingTotal(rows, id, options) {
  const windowDays = (options && options.windowDays) || 7;
  const byDate = {};
  rows.forEach((r) => {
    const v = r.numbers?.[id];
    byDate[r.date] = typeof v === "number" ? v : 0;
  });
  return rows.map((r) => {
    let sum = 0;
    for (let i = 0; i < windowDays; i++) {
      const d = new Date(r.dateObj);
      d.setDate(d.getDate() - i);
      sum += byDate[dateKey(d)] || 0;
    }
    return {
      date: r.date,
      label: r.dateObj.toLocaleDateString(undefined, { day: "numeric", month: "short" }),
      value: byDate[r.date] || 0,
      total: Math.round(sum * 10) / 10,
    };
  });
}

/**
 * Heaviest logged set per session, for the strength progression chart.
 * `exerciseId` may be one load key or an array of keys that are the same
 * movement (see groupLoadKeysByName); a day logged under more than one of them
 * counts once, at its heaviest set.
 */
export function computeLoadSeries(log, exerciseId, excludeDate) {
  const ids = Array.isArray(exerciseId) ? exerciseId : [exerciseId];
  return Object.keys(log)
    .sort()
    .filter((dstr) => dstr !== excludeDate)
    .map((dstr) => {
      const loads = ids.flatMap((id) => log[dstr]?.loads?.[id] || []);
      if (!loads.length) return null;
      const weights = loads.map((e) => (typeof e === "number" ? e : e?.w)).filter((w) => w != null);
      if (!weights.length) return null;
      const parts = dstr.split("-").map(Number);
      return {
        date: dstr,
        label: new Date(parts[0], parts[1] - 1, parts[2]).toLocaleDateString(undefined, {
          day: "numeric",
          month: "short",
        }),
        maxWeight: Math.max.apply(null, weights),
      };
    })
    .filter(Boolean);
}

export { getISOWeek, dateKey, daysBetween };

/** @deprecated use computeSeries(rows, id, { bucket: "scales" }) */
export function computeScaleSeries(rows, id, windowDays) {
  return computeSeries(rows, id, { bucket: "scales", windowDays: windowDays || 7 });
}

/* ---------------------------- Substitution keys ---------------------------
 * Loads are keyed by what was ACTUALLY done, not by the slot. A standard
 * session writes to the plain slot id, exactly as before, so existing history
 * is untouched. A substituted session writes to `<slot>::<variant-slug>`, so a
 * barbell number can never be shown as a dumbbell number, in either direction.
 * ------------------------------------------------------------------------- */

export function slugify(s) {
  return String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

export function loadKeyFor(exId, rec) {
  const sub = rec && rec.subs && rec.subs[exId] && rec.subs[exId].name;
  if (!sub) return exId;
  const key = exId + "::" + slugify(sub);
  // Legacy safety: days logged before variant-keyed loads existed stored a
  // substituted lift under the plain slot id. If that day already holds data
  // there and nothing under the new key, keep using the old one so the numbers
  // stay visible and editable. No migration, nothing moved.
  const loads = (rec && rec.loads) || {};
  const hasNew = Array.isArray(loads[key]) && loads[key].some((s) => s && (s.w != null || s.r != null));
  const hasOld = Array.isArray(loads[exId]) && loads[exId].some((s) => s && (s.w != null || s.r != null));
  if (!hasNew && hasOld) return exId;
  return key;
}

/** "up-1::incline-barbell-press" -> "Incline barbell press" */
export function labelForLoadKey(key, baseNameFor) {
  const i = String(key).indexOf("::");
  if (i === -1) return baseNameFor ? baseNameFor(key) : key;
  const slug = key.slice(i + 2).replace(/-/g, " ");
  return slug.charAt(0).toUpperCase() + slug.slice(1);
}

/**
 * One Progress-dropdown entry per movement, not per load key. The same lift is
 * logged under several keys when it sits in more than one block (up-1 and fb-1
 * are both "Incline dumbbell press") or arrives as a swap
 * ("press-closegrip-db::overhead-triceps-extension"). Keys whose names match
 * once slugified are one movement. Display only: no log data moves, and
 * exercise ids keep their meaning. The label prefers a programme name over a
 * swap slug, because the programme spelling is the one the lifter knows.
 * Returns [{ id, name, keys }] sorted by name; `id` is "name:<slug>".
 */
/**
 * The most recent logged sets per MOVEMENT (not per load key), from days
 * strictly before `beforeKey`. Keyed by the slugified movement name, using the
 * same name rule as groupLoadKeysByName, so "lo-1" (Bulgarian split squat) and
 * "lo-2::bulgarian-split-squat" land on the same entry.
 *
 * Used as a fallback for the "Last: …" line when a swapped exercise has no
 * history under its own key yet — e.g. hip thrust swapped to Bulgarian split
 * squat in Session B, while every earlier Bulgarian split squat was logged
 * under its Session A slot. Read only: no log data moves.
 * Returns { [slug]: { dateObj, entries, key } }.
 */
export function lastLoadsByMovement(log, beforeKey, baseNameFor) {
  const out = {};
  Object.keys(log || {}).sort().forEach((dstr) => {
    if (dstr >= beforeKey) return;
    Object.entries((log[dstr] && log[dstr].loads) || {}).forEach(([key, arr]) => {
      if (!(arr || []).some((e) => e && (e.w != null || e.r != null))) return;
      const slug = slugify(labelForLoadKey(key, baseNameFor));
      if (!slug) return;
      const [y, m, d] = dstr.split("-").map(Number);
      out[slug] = { dateObj: new Date(y, m - 1, d), entries: arr, key };
    });
  });
  return out;
}

export function groupLoadKeysByName(keys, baseNameFor) {
  const groups = new Map();
  for (const key of keys) {
    const name = labelForLoadKey(key, baseNameFor);
    const id = "name:" + slugify(name);
    const g = groups.get(id);
    if (!g) groups.set(id, { id, name, keys: [key], fromSwap: key.includes("::") });
    else {
      g.keys.push(key);
      if (g.fromSwap && !key.includes("::")) { g.name = name; g.fromSwap = false; }
    }
  }
  return [...groups.values()]
    .map(({ id, name, keys: k }) => ({ id, name, keys: k.sort() }))
    .sort((a, b) => a.name.localeCompare(b.name));
}
