/**
 * program-schema.js — the contract for a program definition.
 *
 * ONE file, shared by three callers, so all three agree on what "valid" means:
 *   - Coach-PTapp, before it publishes a definition to `programs.definition`
 *   - the client app, after it fetches one and before it trusts it
 *   - verify-program-delivery.mjs, in the build check
 *
 * Why it exists: every check below marks a place where a bad definition either
 * throws in the client or — worse — silently renders the wrong session. The
 * line references are to app.jsx at BA958B052BF700F2 (126,056 bytes).
 */

export const SCHEMA_VERSION = 2;

/* ------------------------- the standard slot catalogue ---------------------- */

/**
 * The Ski slot's block template (decided 6 Oct 2026, D10; Downhill counts as
 * cardio like XC, D10a 26 Oct). Shaped like Ville's run blocks: the session task
 * first, then the four result fields. The result ids are shared by the three
 * blocks, as Ville's `run-dur` is shared by his run blocks. No targets and no
 * `cardio.sports`: the coach sets targets per client, and without a sports list
 * a block matches through the slot's cardio type until a downhill code and a
 * classic/skate split have actually been seen.
 */
const skiBlock = (label, sessionId, sessionName) => ({
  cat: "ski",
  label,
  exercises: [
    { id: sessionId, name: sessionName, sets: null, presc: "" },
    { id: "ski-dist", name: "Distance", type: "number", unit: "km", presc: "From your watch" },
    { id: "ski-dur", name: "Duration", type: "number", unit: "h:mm:ss", presc: "From your watch · h:mm:ss or mm:ss" },
    { id: "ski-hr-avg", name: "Average heart rate", type: "number", unit: "bpm", presc: "From your watch" },
    { id: "ski-hr-max", name: "Max heart rate", type: "number", unit: "bpm", presc: "From your watch" },
  ],
  cardio: { durationTaskId: "ski-dur", distanceTaskId: "ski-dist", hrAvgTaskId: "ski-hr-avg", hrMaxTaskId: "ski-hr-max" },
});

export const SKI_BLOCKS = {
  "xc-classic": skiBlock("XC-Classic", "ski-classic", "Classic skiing"),
  "xc-skate": skiBlock("XC-Skate", "ski-skate", "Skate skiing"),
  "downhill": skiBlock("Downhill", "ski-downhill", "Downhill skiing"),
};

/**
 * The eight slots every client can have (seven decided by John, 1 Oct 2026;
 * Ski decided 26 Oct, built 14 Nov). A catalogue, not padding: the Coach
 * editor always offers all eight, and a slot is written into a client's
 * programme only when John adds it.
 *
 *   id            the slot id. Existing ids are never renamed — logged history
 *                 resolves through them.
 *   label, color  the slotMeta default for a newly added slot.
 *   countsAsCardio  false for strength and yoga: they are logged but add 0 to
 *                 the weekly cardio total. Every other slot counts, including a
 *                 client-specific one such as Juha's tennis.
 *   sports        the watch-sport codes that belong to the slot by default.
 *   blocks        optional: block templates written into the programme when the
 *                 slot is added (Coach editor addStandardSlot). Only Ski has one.
 *
 * Colours: strength, cardio, bike and yoga are the values already in the live
 * programmes; run, walk, swim and ski are new, picked to sit at least ~20 CIE76
 * apart from every other slot and from the existing Testing and Activity
 * categories, with dark text legible on each in the dark theme.
 */
export const STANDARD_SLOTS = [
  { id: "strength", label: "Strength", color: "#E3A23C", countsAsCardio: false, sports: ["strengthTraining"] },
  { id: "run",      label: "Run",      color: "#E8806A", countsAsCardio: true,  sports: ["running"] },
  { id: "walk",     label: "Walk",     color: "#C9D46B", countsAsCardio: true,  sports: ["walking", "hiking"] },
  { id: "swim",     label: "Swim",     color: "#2E86DE", countsAsCardio: true,  sports: ["swimming"] },
  { id: "bike",     label: "Bike",     color: "#6FCF97", countsAsCardio: true,  sports: ["cycling"] },
  { id: "yoga",     label: "Yoga",     color: "#A99BC9", countsAsCardio: false, sports: ["yoga"] },
  { id: "cardio",   label: "Cardio",   color: "#4CB6C4", countsAsCardio: true,  sports: ["HIIT", "stairExercise", "elliptical", "cardiovascularExercise"] },
  { id: "ski",      label: "Ski",      color: "#B5DDF2", countsAsCardio: true,  sports: ["crossCountrySkiing"], blocks: SKI_BLOCKS },
];

/** The two slots that are logged but are not cardio. */
export const NON_CARDIO_SLOTS = STANDARD_SLOTS.filter((s) => !s.countsAsCardio).map((s) => s.id);

/**
 * Sport codes seen in `wearable_workouts` (Polar rows are mapped to the same
 * codes). An unknown code in a cardio type is a warning, not an error: a new
 * watch sport must not block publishing.
 */
export const KNOWN_SPORTS = [
  "running", "walking", "hiking", "cycling", "swimming", "yoga", "strengthTraining",
  "HIIT", "stairExercise", "elliptical", "cardiovascularExercise", "tennis", "paddleSports",
  "climbing", "golf", "sailing", "stretching", "houseWork", "yardwork", "other",
  "crossCountrySkiing", "nordicWalking",
];

/** Sports that belong to a non-cardio slot; a cardio type can never list one. */
const NON_CARDIO_SPORTS = STANDARD_SLOTS.filter((s) => !s.countsAsCardio).flatMap((s) => s.sports);

/* ------------------------------ small helpers ----------------------------- */

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const isStr = (v) => typeof v === "string" && v.length > 0;
const isHex = (v) => typeof v === "string" && /^#[0-9a-fA-F]{6}$/.test(v);

/** Keys a definition must carry. Missing any of these is a hard failure. */
export const REQUIRED_KEYS = [
  "id", "clientName", "slots", "blocks", "schedule",
  "daily", "tracking", "slotMeta", "slotOptions",
];

/** Keys that may be absent. Listed so an unexpected key can be reported. */
export const OPTIONAL_KEYS = [
  "schemaVersion", "testing", "mobility", "nutritionTargets", "programView",
  "deloadAnchor", "deloadWave", "gentlerNote", "restLabel", "restSubtitle",
  "showDeloadToggle", "usesHeartRate", "startDate",
  "hrZones", "hrZonesSource", "cardioTypes", "breakRule",
];

/* -------------------------------- validate -------------------------------- */

/**
 * validate(def) -> { ok, errors, warnings }
 *
 * errors   = the client must NOT run this definition; fall back to compiled.
 * warnings = it will run, but something is probably a mistake worth seeing.
 */
export function validate(def) {
  const errors = [];
  const warnings = [];
  const E = (m) => errors.push(m);
  const W = (m) => warnings.push(m);

  if (!isObj(def)) return { ok: false, errors: ["definition is not an object"], warnings };

  for (const k of REQUIRED_KEYS) {
    if (def[k] === undefined) E(`missing required key: ${k}`);
  }
  for (const k of Object.keys(def)) {
    if (!REQUIRED_KEYS.includes(k) && !OPTIONAL_KEYS.includes(k)) {
      W(`unrecognised key carried in definition: ${k}`);
    }
  }

  if (def.schemaVersion !== undefined && def.schemaVersion !== SCHEMA_VERSION) {
    W(`schemaVersion is ${def.schemaVersion}, this code expects ${SCHEMA_VERSION}`);
  }

  // --- slots: the array app.jsx iterates at line 2124 to build the day view.
  const slots = def.slots;
  if (!Array.isArray(slots) || slots.length === 0) {
    E("slots must be a non-empty array");
    return { ok: false, errors, warnings };   // nothing below is checkable
  }
  if (!slots.every(isStr)) E("every entry in slots must be a non-empty string");
  if (new Set(slots).size !== slots.length) E("slots contains duplicates");

  // --- hrZones: the client's one zone table, % of max HR. Referenced by
  //     block.cardio.zoneAvg/zoneMax below, so it is validated first.
  const hrZoneIds = [];
  if (def.hrZones !== undefined) {
    if (!Array.isArray(def.hrZones)) E("hrZones must be an array");
    else {
      def.hrZones.forEach((z, i) => {
        if (!isObj(z)) { E(`hrZones[${i}] is not an object`); return; }
        if (isStr(z.id)) hrZoneIds.push(z.id);
        else E(`hrZones[${i}].id must be a non-empty string`);
        if (!isStr(z.label)) E(`hrZones[${i}].label must be a non-empty string`);
        const okRange = typeof z.pctMin === "number" && typeof z.pctMax === "number" &&
          0 < z.pctMin && z.pctMin < z.pctMax && z.pctMax <= 100;
        if (!okRange) {
          E(`hrZones[${i}] must have 0 < pctMin < pctMax <= 100 (got pctMin=${JSON.stringify(z.pctMin)}, pctMax=${JSON.stringify(z.pctMax)})`);
        }
      });
      const dup = hrZoneIds.filter((v, i) => hrZoneIds.indexOf(v) !== i);
      if (dup.length) E(`hrZones has duplicate ids: ${[...new Set(dup)].join(", ")}`);
    }
  }

  // --- hrZonesSource: "garmin" = the bpm limits come from the client's watch and
  //     follow it (28 Dec 2026). hrZones then supplies only the ids and labels,
  //     so it must hold exactly the five zones Garmin has.
  if (def.hrZonesSource !== undefined) {
    if (def.hrZonesSource !== "garmin") E(`hrZonesSource must be "garmin" when present (got ${JSON.stringify(def.hrZonesSource)})`);
    else if ([...hrZoneIds].sort().join() !== "Z1,Z2,Z3,Z4,Z5") E(`hrZonesSource "garmin" needs hrZones with the ids Z1 to Z5 (got ${hrZoneIds.join(", ") || "none"})`);
  }

  // --- cardioTypes: the coach's list for extra cardio. `slot` means "a
  //     workout of this sport satisfies that planned slot"; without it the
  //     type is extras-only. Id "other" is reserved — it is implicit and
  //     never listed.
  if (def.cardioTypes !== undefined) {
    if (!Array.isArray(def.cardioTypes)) E("cardioTypes must be an array");
    else {
      const ids = [];
      const sportOwners = {};
      def.cardioTypes.forEach((t, i) => {
        if (!isObj(t)) { E(`cardioTypes[${i}] is not an object`); return; }
        if (isStr(t.id)) {
          if (t.id === "other") E(`cardioTypes[${i}].id "other" is reserved`);
          ids.push(t.id);
        } else E(`cardioTypes[${i}].id must be a non-empty string`);
        if (!isStr(t.label)) E(`cardioTypes[${i}].label must be a non-empty string`);
        if (t.sports !== undefined) {
          if (!Array.isArray(t.sports) || !t.sports.every(isStr)) {
            E(`cardioTypes[${i}].sports must be an array of strings`);
          } else {
            t.sports.forEach((s) => {
              if (!sportOwners[s]) sportOwners[s] = [];
              sportOwners[s].push(isStr(t.id) ? t.id : `cardioTypes[${i}]`);
              if (NON_CARDIO_SPORTS.includes(s)) {
                E(`cardioTypes[${i}].sports lists "${s}", which is not cardio — strength and yoga are never cardio types`);
              } else if (!KNOWN_SPORTS.includes(s)) {
                W(`cardioTypes[${i}].sports lists "${s}", which is not a known watch-sport code — it will only match if a watch reports exactly that`);
              }
            });
          }
        }
        if (t.slot !== undefined && (!isStr(t.slot) || !slots.includes(t.slot))) {
          E(`cardioTypes[${i}].slot "${t.slot}" is not in slots`);
        }
      });
      const dup = ids.filter((v, i) => ids.indexOf(v) !== i);
      if (dup.length) E(`cardioTypes has duplicate ids: ${[...new Set(dup)].join(", ")}`);
      for (const [sport, owners] of Object.entries(sportOwners)) {
        if (owners.length > 1) W(`sport "${sport}" is listed under more than one cardio type: ${owners.join(", ")}`);
      }
    }
  }

  // --- slotMeta: app.jsx line 2129 reads meta.cat off this. A slot with no
  //     entry here is the crash the whole contract exists to prevent.
  if (isObj(def.slotMeta)) {
    for (const s of slots) {
      const m = def.slotMeta[s];
      if (!isObj(m)) { E(`slotMeta.${s} is missing — app.jsx would throw on meta.cat`); continue; }
      if (!isStr(m.label)) E(`slotMeta.${s}.label must be a non-empty string`);
      if (!isHex(m.color)) E(`slotMeta.${s}.color must be a #rrggbb hex string (got ${JSON.stringify(m.color)})`);
      for (const k of Object.keys(m)) {
        if (!["label", "color", "cat"].includes(k)) W(`slotMeta.${s} carries unexpected key: ${k}`);
      }
    }
  } else E("slotMeta must be an object");

  // --- blocks: the sessions themselves. app.jsx reads blocks[slot][value].
  if (isObj(def.blocks)) {
    for (const s of slots) {
      if (!isObj(def.blocks[s])) E(`blocks.${s} is missing — no sessions defined for that slot`);
    }
    for (const g of Object.keys(def.blocks)) {
      if (!slots.includes(g)) W(`blocks.${g} has no matching slot, so it is unreachable`);
      for (const [key, blk] of Object.entries(def.blocks[g] || {})) {
        if (!isObj(blk)) { E(`blocks.${g}.${key} is not an object`); continue; }
        if (!isStr(blk.label)) E(`blocks.${g}.${key}.label must be a non-empty string`);
        if (blk.exercises !== undefined) {
          if (!Array.isArray(blk.exercises)) E(`blocks.${g}.${key}.exercises must be an array`);
          else blk.exercises.forEach((ex, i) => {
            if (!isObj(ex)) E(`blocks.${g}.${key}.exercises[${i}] is not an object`);
            else {
              if (!isStr(ex.id)) E(`blocks.${g}.${key}.exercises[${i}] has no id`);
              if (ex.auto !== undefined) E(`blocks.${g}.${key}.exercises[${i}] carries auto — auto is only for daily tasks`);
              if (ex.zones !== undefined && !(Array.isArray(ex.zones) && ex.zones.length && ex.zones.every((z) => hrZoneIds.includes(z)))) {
                E(`blocks.${g}.${key}.exercises[${i}].zones must list ids from hrZones`);
              }
            }
          });
        }
        if (blk.cardio !== undefined) {
          validateBlockCardio(blk, g, key, slots, hrZoneIds, E, W);
        }
      }
    }
  } else E("blocks must be an object");

  // --- slotOptions: the "Change" buttons at app.jsx line 2166.
  //     An option whose value has no block resolves to an empty session.
  if (isObj(def.slotOptions)) {
    for (const s of slots) {
      const opts = def.slotOptions[s];
      if (!Array.isArray(opts) || opts.length === 0) {
        E(`slotOptions.${s} is missing or empty — the Change picker would throw`);
        continue;
      }
      if (!opts.some((o) => isObj(o) && o.value === null)) {
        W(`slotOptions.${s} has no { value: null } entry, so the slot cannot be cleared`);
      }
      opts.forEach((o, i) => {
        if (!isObj(o)) { E(`slotOptions.${s}[${i}] is not an object`); return; }
        if (!isStr(o.label)) E(`slotOptions.${s}[${i}].label must be a non-empty string`);
        if (o.value === null) return;
        if (!isStr(o.value)) { E(`slotOptions.${s}[${i}].value must be a string or null`); return; }
        if (isObj(def.blocks) && isObj(def.blocks[s]) && def.blocks[s][o.value] === undefined) {
          E(`slotOptions.${s} offers "${o.value}" but blocks.${s}.${o.value} does not exist`);
        }
      });
    }
  } else E("slotOptions must be an object");

  // --- schedule: the default week. A value with no block here is the silent
  //     failure mode — the day renders as rest and nobody sees an error.
  if (isObj(def.schedule)) {
    for (const wk of ["A", "B"]) {
      if (!isObj(def.schedule[wk])) { E(`schedule.${wk} is missing`); continue; }
      for (const [dow, day] of Object.entries(def.schedule[wk])) {
        if (!/^[0-6]$/.test(dow)) { W(`schedule.${wk} has key "${dow}", expected 0-6`); continue; }
        if (!isObj(day)) { E(`schedule.${wk}.${dow} is not an object`); continue; }
        for (const [k, v] of Object.entries(day)) {
          if (k === "note") continue;
          if (!slots.includes(k)) { W(`schedule.${wk}.${dow} sets "${k}", which is not a slot`); continue; }
          if (v === null) continue;
          if (isObj(def.blocks) && isObj(def.blocks[k]) && def.blocks[k][v] === undefined) {
            E(`schedule.${wk}.${dow}.${k} = "${v}" but blocks.${k}.${v} does not exist — that day would silently render as rest`);
          }
        }
      }
    }
  } else E("schedule must be an object");

  // --- mobility / nutritionTargets: display data, so shape only.
  if (def.mobility !== undefined) {
    if (!Array.isArray(def.mobility)) E("mobility must be an array");
    else def.mobility.forEach((m, i) => {
      if (!isObj(m) || !isStr(m.id)) E(`mobility[${i}] must be an object with an id`);
    });
  }
  if (def.nutritionTargets !== undefined) {
    if (!isObj(def.nutritionTargets)) E("nutritionTargets must be an object");
    else for (const k of Object.keys(def.nutritionTargets)) {
      const t = def.nutritionTargets[k];
      if (!isObj(t)) E(`nutritionTargets.${k} is not an object`);
      else for (const f of ["cal", "protein", "fat", "carbs"]) {
        if (typeof t[f] !== "number") E(`nutritionTargets.${k}.${f} must be a number`);
      }
    }
  }

  // --- tracking / daily: duplicate ids overwrite each other in the log.
  if (isObj(def.tracking)) {
    const ids = [];
    for (const g of ["scales", "numbers", "rates"]) {
      const arr = def.tracking[g];
      if (arr === undefined) continue;
      if (!Array.isArray(arr)) { E(`tracking.${g} must be an array`); continue; }
      arr.forEach((t, i) => {
        // A bare string is the documented shorthand: app.jsx normalises it with
        // `typeof spec === "string" ? { id: spec, label: spec } : spec`, and
        // Henna's programme uses it (scales: ["energy", "symptoms"]). Rejecting
        // it here would fail a working programme.
        if (isStr(t)) { ids.push(t); return; }
        if (!isObj(t) || !isStr(t.id)) E(`tracking.${g}[${i}] must be a string, or an object with an id`);
        else ids.push(t.id);
      });
    }
    // Other keys on tracking are feature flags (weight, nutrition, testing,
    // heartRate) rather than metric groups, so they are left alone.
    const dup = ids.filter((v, i) => ids.indexOf(v) !== i);
    if (dup.length) E(`duplicate tracking ids: ${[...new Set(dup)].join(", ")}`);
  } else E("tracking must be an object");

  if (!isObj(def.daily) && !Array.isArray(def.daily)) E("daily must be an object or array");
  else validateDailyAuto(def.daily, E);

  // --- breakRule: sessions pause by a daily score (break-rule.js).
  if (def.breakRule !== undefined) validateBreakRule(def, E);

  // --- programView: the generated Program tab.
  if (def.programView !== undefined) {
    validateProgramView(def, E, W);
  }

  // --- JSON round-trip. A function or a React component here means the
  //     definition cannot survive being stored, and the loss is silent.
  try {
    const round = JSON.parse(JSON.stringify(def));
    if (JSON.stringify(round) !== JSON.stringify(def)) {
      W("definition does not round-trip through JSON unchanged");
    }
  } catch (err) {
    E(`definition is not JSON-serialisable: ${err.message}`);
  }
  const bad = findNonData(def);
  if (bad.length) E(`non-data values (function/symbol) at: ${bad.slice(0, 5).join(", ")}`);

  return { ok: errors.length === 0, errors, warnings };
}

/* ------------------------------ daily auto-tick ----------------------------- */

/**
 * A daily task may carry `auto: { source: "steps", min: N }` (decided 7 Oct
 * 2026, D11): it ticks itself once that day's Oura steps reach N. Only a plain
 * check task — no `type` — can do that, and Oura steps are the only source.
 * Checked in `tasks` and in each `byDayType` variant's `tasks`.
 */
function validateDailyAuto(daily, E) {
  const sections = Array.isArray(daily) ? daily : [];
  sections.forEach((sec, i) => {
    if (!isObj(sec)) return;
    const lists = [[`daily[${i}].tasks`, sec.tasks]];
    if (isObj(sec.byDayType)) {
      for (const [dt, v] of Object.entries(sec.byDayType)) {
        if (isObj(v)) lists.push([`daily[${i}].byDayType.${dt}.tasks`, v.tasks]);
      }
    }
    for (const [at, tasks] of lists) {
      if (!Array.isArray(tasks)) continue;
      tasks.forEach((t, j) => {
        if (!isObj(t) || t.auto === undefined) return;
        const where = `${at}[${j}]${isStr(t.id) ? ` (${t.id})` : ""}.auto`;
        const a = t.auto;
        if (!isObj(a) || a.source !== "steps") E(`${where}.source must be "steps" (got ${JSON.stringify(isObj(a) ? a.source : a)})`);
        if (!isObj(a) || !(Number.isInteger(a.min) && a.min >= 1)) E(`${where}.min must be an integer of at least 1 (got ${JSON.stringify(isObj(a) ? a.min : a)})`);
        if (t.type !== undefined) E(`${where} is on a task with type "${t.type}" — only a plain check task can tick itself`);
      });
    }
  });
}

/* ------------------------------- break rule --------------------------------- */

/** Every id in the programme outside the rule itself, with the daily scales apart. */
function idsOutsideRule(def) {
  const ids = new Set();
  const walk = (v) => {
    if (Array.isArray(v)) { v.forEach(walk); return; }
    if (!isObj(v)) return;
    if (isStr(v.id)) ids.add(v.id);
    if (isStr(v.countId)) ids.add(v.countId);
    Object.values(v).forEach(walk);
  };
  const { breakRule, ...rest } = def;
  // A bad definition may hold a cycle; findNonData reports it, this must not hang.
  try { walk(JSON.parse(JSON.stringify(rest))); } catch { /* reported below */ }
  const scales = def.tracking && def.tracking.scales;
  if (Array.isArray(scales)) scales.filter(isStr).forEach((id) => ids.add(id));
  return ids;
}

function dailyScaleIds(def) {
  const out = [];
  for (const sec of Array.isArray(def.daily) ? def.daily : []) {
    if (!isObj(sec)) continue;
    const variants = isObj(sec.byDayType) ? Object.values(sec.byDayType).filter(isObj) : [];
    for (const list of [sec.tasks, ...variants.map((v) => v.tasks)]) {
      if (Array.isArray(list)) list.forEach((t) => { if (isObj(t) && t.type === "scale") out.push(t.id); });
    }
  }
  return out;
}

/**
 * `breakRule` (1 Jan 2027): a high score on one daily scale puts sessions and
 * exercises on a break. The numbers, slots, blocks ("slot/key") and every word
 * the client reads are data. Slots and blocks must exist, or the rule would
 * silently cover nothing.
 */
function validateBreakRule(def, E) {
  const r = def.breakRule;
  if (!isObj(r)) { E("breakRule must be an object"); return; }

  if (!isStr(r.scaleId) || !dailyScaleIds(def).includes(r.scaleId)) {
    E(`breakRule.scaleId "${r.scaleId}" is not a daily task of type "scale"`);
  }
  const nums = [r.releaseAt, r.cautionAt, r.breakAt];
  if (!nums.every(Number.isInteger) || !(r.releaseAt < r.cautionAt && r.cautionAt < r.breakAt)) {
    E(`breakRule needs whole numbers with releaseAt < cautionAt < breakAt (got ${nums.map((n) => JSON.stringify(n)).join(", ")})`);
  }
  if (!Number.isInteger(r.minDays) || r.minDays < 1) {
    E(`breakRule.minDays must be a whole number of at least 1 (got ${JSON.stringify(r.minDays)})`);
  }

  const list = (key, each) => {
    if (r[key] === undefined) return;
    if (!Array.isArray(r[key]) || !r[key].every(isStr)) { E(`breakRule.${key} must be an array of strings`); return; }
    if (each) r[key].forEach(each);
  };
  const blockMustExist = (at) => (v) => {
    const i = v.indexOf("/");
    const group = i > 0 && isObj(def.blocks) ? def.blocks[v.slice(0, i)] : null;
    if (!isObj(group) || !isObj(group[v.slice(i + 1)])) E(`breakRule.${at} names "${v}", which is not a block (slot/key)`);
  };
  for (const key of ["breakSlots", "lastSlots"]) {
    list(key, (s) => { if (!def.slots.includes(s)) E(`breakRule.${key} names "${s}", which is not in slots`); });
  }
  for (const key of ["breakBlocks", "lastBlocks"]) list(key, blockMustExist(key));
  list("patterns");

  if (r.notes !== undefined) {
    if (!isObj(r.notes)) E("breakRule.notes must be an object");
    else for (const [phase, notes] of Object.entries(r.notes)) {
      if (!["break", "caution", "ease"].includes(phase)) { E(`breakRule.notes.${phase} is not a phase (break, caution, ease)`); continue; }
      if (!isObj(notes)) { E(`breakRule.notes.${phase} must be an object`); continue; }
      for (const [at, text] of Object.entries(notes)) {
        blockMustExist(`notes.${phase}`)(at);
        if (!isStr(text)) E(`breakRule.notes.${phase}["${at}"] must be a non-empty string`);
      }
    }
  }
  if (r.title !== undefined && !isStr(r.title)) E("breakRule.title must be a non-empty string when present");

  const taken = idsOutsideRule(def);
  for (const key of ["flag", "test"]) {
    const t = r[key];
    if (t === undefined) continue;
    if (!isObj(t) || !isStr(t.id) || !isStr(t.label)) { E(`breakRule.${key} must have an id and a label`); continue; }
    if (taken.has(t.id)) E(`breakRule.${key}.id "${t.id}" is already used elsewhere in the programme`);
    taken.add(t.id);
  }
  if (isObj(r.flag) && r.flag.advice !== undefined && !isStr(r.flag.advice)) E("breakRule.flag.advice must be a non-empty string when present");
  if (isObj(r.test) && r.test.options !== undefined) {
    if (!Array.isArray(r.test.options)) E("breakRule.test.options must be an array");
    else r.test.options.forEach((o, i) => {
      if (!isObj(o) || !isStr(o.label) || !isStr(o.value)) E(`breakRule.test.options[${i}] must have a label and a value`);
    });
  }
}

/* -------------------------------- cardio ------------------------------------ */

/**
 * A structured target on a planned block: `blocks[slot][key].cardio`.
 * All fields optional. `durationTaskId` names which task in this SAME block's
 * `exercises` logs the minutes actually done — weeklyCardioMinutes reads it
 * from there rather than guessing from an id pattern. `distanceTaskId`,
 * `hrAvgTaskId` and `hrMaxTaskId` name the tasks that log distance and heart
 * rate the same way; all four are result fields, not separate ticks.
 */
function validateBlockCardio(blk, group, key, slots, hrZoneIds, E, W) {
  const c = blk.cardio;
  const at = `blocks.${group}.${key}.cardio`;
  if (!isObj(c)) { E(`${at} must be an object`); return; }

  for (const f of ["durationMin", "distanceKm"]) {
    if (c[f] !== undefined && !(typeof c[f] === "number" && c[f] > 0)) {
      E(`${at}.${f} must be a positive number`);
    }
  }
  if (c.pace !== undefined && !(isStr(c.pace) && /^\d{1,2}:[0-5]\d$/.test(c.pace))) {
    E(`${at}.pace must match m:ss or mm:ss, target only (got ${JSON.stringify(c.pace)})`);
  }
  for (const f of ["zoneAvg", "zoneMax"]) {
    if (c[f] === undefined) continue;
    if (!isStr(c[f])) E(`${at}.${f} must be a string id`);
    else if (!hrZoneIds.includes(c[f])) E(`${at}.${f} "${c[f]}" is not an id in hrZones`);
  }
  if (c.note !== undefined && !isStr(c.note)) E(`${at}.note must be a non-empty string when present`);
  // `sports`: the watch-sport codes that fill THIS block when it is the one
  // scheduled (cardio.js matchDay). Optional; absent means "use cardioTypes".
  // An unknown code is a warning, as in cardioTypes: a new watch sport must not
  // block publishing. Strength and yoga are never cardio, so never listed.
  if (c.sports !== undefined) {
    if (!Array.isArray(c.sports) || !c.sports.every(isStr)) {
      E(`${at}.sports must be an array of strings`);
    } else {
      for (const s of c.sports) {
        if (NON_CARDIO_SPORTS.includes(s)) E(`${at}.sports lists "${s}", which is not cardio — strength and yoga never fill a cardio block`);
        else if (!KNOWN_SPORTS.includes(s)) W(`${at}.sports lists "${s}", which is not a known watch-sport code — it will only match if a watch reports exactly that`);
      }
    }
  }
  // Each names a type:"number" task in this SAME block's exercises. The four are
  // result fields: logged by hand or filled from a confirmed wearable session.
  for (const f of ["durationTaskId", "distanceTaskId", "hrAvgTaskId", "hrMaxTaskId"]) {
    if (c[f] === undefined) continue;
    if (!isStr(c[f])) { E(`${at}.${f} must be a string`); continue; }
    const exercises = Array.isArray(blk.exercises) ? blk.exercises : [];
    const task = exercises.find((ex) => isObj(ex) && ex.id === c[f]);
    if (!task) {
      E(`${at}.${f} "${c[f]}" is not the id of a task in this block's exercises`);
    } else if ((task.type || "exercise") !== "number") {
      E(`${at}.${f} "${c[f]}" must name a task with type "number" (got "${task.type || "exercise"}")`);
    }
  }
  if (group === "strength") W(`${at} is on a block whose slot is "strength"`);
}

/* ------------------------------ programView -------------------------------- */

/**
 * The Program tab as data.
 *
 * Each entry is one collapsible card, in order. A card has a title, an optional
 * subtitle and colour, and an ordered `body` of parts.
 *
 * The body is a LIST, not a single kind. That is the shape the real Program tabs
 * need: Ville's "Running" card is an exercise list followed by a prose note,
 * "Yoga and daily mobility" is two exercise lists then a note, and Juha's
 * nutrition card is a table plus two paragraphs. A one-kind-per-card model
 * cannot express any of those.
 *
 * Body part types:
 *   heading   — a bold lead-in line inside the card
 *   paragraph — one block of prose; `strong` optionally bolds a lead-in phrase
 *   lines     — short lines kept on separate rows (numbered goals, rules)
 *   exercises — the exercise list of one or more blocks in a group
 *   mobility  — the mobility list
 *   week      — the generated default-week table, built from `schedule`
 *   table     — a small labelled grid (heart-rate zones, macro targets)
 *   list      — a bullet list, or a numbered one with `ordered: true`
 *   nutrition — renders `nutritionTargets`; optional `order` and `labels`
 *
 * Wherever a part takes text (`paragraph.text`/`strong`, `lines.items[]`,
 * `list.items[]`) it may instead take an array of segments: a plain string,
 * `{ "strong": "…" }` or `{ "em": "…" }`. Plain JSON only — no HTML, no markdown.
 * `paragraph` and `list` also take `tone`: "secondary" or "muted".
 *
 * A card may also set `titleFrom: { group, key }` to take its title and subtitle
 * from a block rather than repeating them, and an `exercises` part may set
 * `groupByBlock: true` to show each block's own label above its list.
 *
 * Colour is a TOKEN, never a raw hex: "accent", "accent2", or "cat:<name>" to
 * follow a category colour. Themes are per-client and switchable, so a hex here
 * would survive a theme change and clash with it.
 */
export const PROGRAM_VIEW_PART_TYPES = [
  "heading", "paragraph", "lines", "list", "exercises", "mobility", "week", "table", "nutrition",
];

const TONES = ["secondary", "muted"];

const COLOR_TOKEN = /^(accent|accent2|cat:[a-zA-Z][a-zA-Z0-9_-]*)$/;

/** Keys each part type defines, used to catch typos that would render nothing. */
const PART_KEYS = {
  heading:   ["text"],
  paragraph: ["text", "strong", "tone"],
  lines:     ["items"],
  list:      ["items", "ordered", "tone"],
  exercises: ["group", "keys", "excludeTyped", "groupByBlock", "label"],
  mobility:  [],
  week:      ["week"],
  table:     ["columns", "rows"],
  nutrition: ["order", "labels"],
};

/**
 * Text that may be a plain string or an array of segments. Returns true when
 * valid; otherwise reports through E and returns false. The wording for a bad
 * plain value is the one the string-only checks always used.
 */
function validateRich(v, at, E) {
  if (!Array.isArray(v)) {
    if (!isStr(v)) { E(`${at} must be a non-empty string`); return false; }
    return true;
  }
  if (!v.length) { E(`${at} must not be an empty array of segments`); return false; }
  let good = true;
  v.forEach((seg, k) => {
    if (typeof seg === "string") {
      if (!seg.length) { E(`${at}[${k}] is an empty string`); good = false; }
      return;
    }
    const keys = isObj(seg) ? Object.keys(seg) : [];
    if (keys.length !== 1 || !["strong", "em"].includes(keys[0]) || !isStr(seg[keys[0]])) {
      E(`${at}[${k}] must be a string, { "strong": "…" } or { "em": "…" } (got ${JSON.stringify(seg)})`);
      good = false;
    }
  });
  return good;
}

function validateProgramView(def, E, W) {
  const pv = def.programView;
  if (!Array.isArray(pv)) { E("programView must be an array of cards"); return; }
  if (!pv.length) { W("programView is an empty array — the Program tab would be blank"); return; }

  pv.forEach((card, i) => {
    const at = `programView[${i}]`;
    if (!isObj(card)) { E(`${at} is not an object`); return; }

    // A card may take its title from a block instead of repeating it. Ville's
    // three strength cards are titled "A — Legs" and so on; hardcoding those
    // strings would leave a stale title the moment a coach renames the block,
    // which is the same class of bug this whole contract removes.
    if (card.titleFrom !== undefined) {
      const tf = card.titleFrom;
      if (!isObj(tf) || !isStr(tf.group) || !isStr(tf.key)) {
        E(`${at}.titleFrom must be { group, key }`);
      } else {
        const grp = isObj(def.blocks) ? def.blocks[tf.group] : null;
        if (!isObj(grp)) E(`${at}.titleFrom.group "${tf.group}" does not exist in blocks`);
        else if (grp[tf.key] === undefined) E(`${at}.titleFrom references blocks.${tf.group}.${tf.key}, which does not exist`);
      }
      if (card.title !== undefined && !isStr(card.title)) E(`${at}.title must be a non-empty string when present`);
    } else if (!isStr(card.title)) {
      E(`${at}.title must be a non-empty string (or use titleFrom)`);
    }
    if (card.subtitle !== undefined && !isStr(card.subtitle)) E(`${at}.subtitle must be a non-empty string when present`);
    if (card.color !== undefined) {
      if (!isStr(card.color) || !COLOR_TOKEN.test(card.color)) {
        E(`${at}.color must be "accent", "accent2" or "cat:<name>" (got ${JSON.stringify(card.color)}) — a raw hex would not follow a theme change`);
      }
    }
    if (card.defaultOpen !== undefined && typeof card.defaultOpen !== "boolean") {
      E(`${at}.defaultOpen must be a boolean`);
    }
    for (const k of Object.keys(card)) {
      if (!["title", "subtitle", "color", "defaultOpen", "titleFrom", "body"].includes(k)) {
        W(`${at} carries unrecognised key "${k}" — it will not render`);
      }
    }
    if (!Array.isArray(card.body) || !card.body.length) {
      E(`${at}.body must be a non-empty array of parts`);
      return;
    }
    card.body.forEach((part, j) => validatePart(def, part, `${at}.body[${j}]`, E, W));
  });
}

/** Keys any part may carry, on top of the ones its own type defines. */
const COMMON_PART_KEYS = ["type", "color", "muted"];

function validatePart(def, part, at, E, W) {
  if (!isObj(part)) { E(`${at} is not an object`); return; }
  if (!PROGRAM_VIEW_PART_TYPES.includes(part.type)) {
    E(`${at}.type must be one of ${PROGRAM_VIEW_PART_TYPES.join(", ")} (got ${JSON.stringify(part.type)})`);
    return;
  }

  // A part may override its card's colour — Ville's yoga list sits in a
  // mobility-coloured card but is drawn in the yoga colour. Same token rule as
  // the card, for the same reason: a hex would not follow a theme change.
  if (part.color !== undefined && (!isStr(part.color) || !COLOR_TOKEN.test(part.color))) {
    E(`${at}.color must be "accent", "accent2" or "cat:<name>" (got ${JSON.stringify(part.color)})`);
  }
  if (part.muted !== undefined && typeof part.muted !== "boolean") {
    E(`${at}.muted must be a boolean`);
  }

  // An unrecognised key is almost always a typo that would render as nothing at
  // all, so it is worth saying out loud rather than ignoring.
  const allowed = COMMON_PART_KEYS.concat(PART_KEYS[part.type] || []);
  for (const k of Object.keys(part)) {
    if (!allowed.includes(k)) W(`${at} carries unrecognised key "${k}" — it will not render`);
  }

  if (part.type === "heading") {
    if (!isStr(part.text)) E(`${at}.text must be a non-empty string`);
  }

  if (part.type === "paragraph") {
    validateRich(part.text, `${at}.text`, E);
    if (part.strong !== undefined) validateRich(part.strong, `${at}.strong`, E);
    if (part.tone !== undefined && !TONES.includes(part.tone)) {
      E(`${at}.tone must be "secondary" or "muted" (got ${JSON.stringify(part.tone)})`);
    }
  }

  if (part.type === "lines") {
    if (!Array.isArray(part.items) || !part.items.length) E(`${at}.items must be a non-empty array`);
    else part.items.forEach((t, k) => validateRich(t, `${at}.items[${k}]`, E));
  }

  if (part.type === "list") {
    if (!Array.isArray(part.items)) E(`${at}.items must be an array`);
    else if (!part.items.length) E(`${at}.items must be a non-empty array`);
    else part.items.forEach((t, k) => validateRich(t, `${at}.items[${k}]`, E));
    if (part.ordered !== undefined && typeof part.ordered !== "boolean") E(`${at}.ordered must be a boolean`);
    if (part.tone !== undefined && !TONES.includes(part.tone)) {
      E(`${at}.tone must be "secondary" or "muted" (got ${JSON.stringify(part.tone)})`);
    }
  }

  if (part.type === "exercises") {
    if (!isStr(part.group)) { E(`${at}.group must name a block group`); return; }
    const grp = isObj(def.blocks) ? def.blocks[part.group] : null;
    if (!isObj(grp)) { E(`${at}.group "${part.group}" does not exist in blocks`); return; }
    if (part.keys !== undefined) {
      if (!Array.isArray(part.keys) || !part.keys.length) { E(`${at}.keys must be a non-empty array when present`); return; }
      // THE check this whole section exists for. The compiled ProgramView
      // hardcodes ["a","b","c"] and throws if a key is renamed or dropped;
      // here a stale reference is a validation error, caught before it ships.
      part.keys.forEach((k) => {
        if (grp[k] === undefined) E(`${at}.keys references blocks.${part.group}.${k}, which does not exist`);
      });
    }
    if (part.excludeTyped !== undefined && typeof part.excludeTyped !== "boolean") {
      E(`${at}.excludeTyped must be a boolean`);
    }
    if (part.groupByBlock !== undefined && typeof part.groupByBlock !== "boolean") {
      E(`${at}.groupByBlock must be a boolean`);
    }
    if (part.label !== undefined && !isStr(part.label)) E(`${at}.label must be a non-empty string when present`);
  }

  if (part.type === "mobility" && def.mobility === undefined) {
    E(`${at} is a mobility part but the definition has no mobility list`);
  }

  if (part.type === "nutrition" && def.nutritionTargets === undefined) {
    E(`${at} is a nutrition part but the definition has no nutritionTargets`);
  }

  if (part.type === "nutrition") {
    const targets = isObj(def.nutritionTargets) ? def.nutritionTargets : null;
    if (part.order !== undefined) {
      if (!Array.isArray(part.order) || !part.order.length || !part.order.every(isStr)) {
        E(`${at}.order must be a non-empty array of day-type names`);
      } else if (targets) {
        part.order.forEach((k) => {
          if (targets[k] === undefined) E(`${at}.order names "${k}", which is not in nutritionTargets`);
        });
      }
    }
    if (part.labels !== undefined) {
      if (!isObj(part.labels) || !Object.values(part.labels).every(isStr)) {
        E(`${at}.labels must be an object of day-type name to non-empty label`);
      }
    }
  }

  if (part.type === "week") {
    if (part.week !== undefined && !["A", "B"].includes(part.week)) {
      E(`${at}.week must be "A" or "B" when present`);
    }
  }

  if (part.type === "table") {
    if (part.columns !== undefined) {
      if (!Array.isArray(part.columns) || !part.columns.length) E(`${at}.columns must be a non-empty array when present`);
      else part.columns.forEach((c, k) => { if (!isStr(c)) E(`${at}.columns[${k}] must be a non-empty string`); });
    }
    if (!Array.isArray(part.rows) || !part.rows.length) { E(`${at}.rows must be a non-empty array`); return; }
    part.rows.forEach((r, k) => {
      if (!Array.isArray(r) || !r.length) { E(`${at}.rows[${k}] must be a non-empty array`); return; }
      if (!r.every((c) => typeof c === "string")) E(`${at}.rows[${k}] must contain only strings`);
      if (part.columns && r.length !== part.columns.length) {
        E(`${at}.rows[${k}] has ${r.length} cells but there are ${part.columns.length} columns`);
      }
    });
  }
}

/* --------------------------- non-data value scan --------------------------- */

/**
 * Walk the definition for values that cannot be stored (functions, symbols) and
 * for genuine cycles.
 *
 * `stack` holds only the CURRENT ancestor chain, not everything already seen.
 * That distinction matters: the program files deliberately share objects —
 * `SCHEDULE = { A: WEEK, B: WEEK }` is one object referenced twice, and an
 * exercise like BSS appears in several blocks. A shared reference is a DAG and
 * serialises fine (JSON just writes it out twice); only an object that contains
 * itself is a real cycle. A global "seen" set cannot tell those apart and would
 * reject every valid compiled programme.
 */
function findNonData(v, path = "definition", stack = new Set(), out = []) {
  if (out.length >= 10) return out;
  const t = typeof v;
  if (t === "function" || t === "symbol" || t === "bigint") { out.push(`${path} (${t})`); return out; }
  if (v === null || t !== "object") return out;
  if (stack.has(v)) { out.push(`${path} (circular)`); return out; }
  stack.add(v);
  if (Array.isArray(v)) v.forEach((x, i) => findNonData(x, `${path}[${i}]`, stack, out));
  else for (const [k, x] of Object.entries(v)) findNonData(x, `${path}.${k}`, stack, out);
  stack.delete(v);          // leaving this node: siblings may share it legitimately
  return out;
}

/* -------------------------------- resolve ---------------------------------- */

/**
 * Pick the definition in force on `date` from rows the coach published:
 * the greatest effective_from that is <= date. Same rule Coach-PTapp scores by,
 * so a past day can be re-scored against the programme that was actually live.
 *
 * rows: [{ id, effective_from, definition }]  — effective_from may be
 * "-infinity", which Postgres returns for the oldest rows.
 */
export function resolveForDate(rows, date) {
  if (!Array.isArray(rows) || !rows.length) return null;
  const target = toDayNumber(date);
  let best = null;
  let bestFrom = -Infinity;
  for (const r of rows) {
    const from = effectiveFromNumber(r && r.effective_from);
    if (from === null || from > target) continue;
    if (from >= bestFrom) { bestFrom = from; best = r; }
  }
  return best;
}

function toDayNumber(date) {
  const d = date instanceof Date ? date : new Date(date);
  return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
}

function effectiveFromNumber(v) {
  if (v === "-infinity" || v === null || v === undefined) return -Infinity;
  if (v === "infinity") return Infinity;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v));
  if (!m) return null;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

/* ------------------------- defended metadata access ------------------------ */
/**
 * Every read of slot metadata in the client goes through these.
 *
 * Why: `PROGRAM.slots` drives the loop that renders a day, and with delivery
 * that array comes from the database while the bundle is whatever was last
 * deployed. A winter programme that adds a "ski" slot therefore asks the app for
 * metadata it has never compiled. Before this, app.jsx read SLOT_META[slot]
 * directly and the next line touched meta.cat — an unknown slot was a white
 * screen. These accessors turn that into a plain grey session instead.
 *
 * They are deliberately NOT a substitute for validate(): a definition that
 * fails validation should be rejected and the compiled one used. This is the
 * second line of defence, for the case that slips through.
 */

export const FALLBACK_SLOT_COLOR = "#8891A3";

/** Title-case a slot key for display: "ski" -> "Ski", "nordic_walk" -> "Nordic walk". */
function labelFromKey(slot) {
  if (!slot || typeof slot !== "string") return "Session";
  const words = slot.replace(/[_-]+/g, " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function slotMetaFor(program, slot) {
  const m = program && program.slotMeta && program.slotMeta[slot];
  if (m && typeof m === "object") return m;
  return { label: labelFromKey(slot), color: FALLBACK_SLOT_COLOR };
}

/** Always returns a usable array, so `.map` in the picker cannot throw. */
export function slotOptionsFor(program, slot) {
  const o = program && program.slotOptions && program.slotOptions[slot];
  if (Array.isArray(o) && o.length) return o;
  return [{ value: null, label: "None" }];
}

/**
 * Does the slot offer anything to pick? False when its only option is "None" —
 * a slot the coach has added but not yet given a block. The Calendar leaves such
 * a slot out of its legend and day panel, except on a day that has a value in it.
 */
export function slotHasChoices(program, slot) {
  return slotOptionsFor(program, slot).some((o) => o && o.value != null);
}

/** Always returns an object, so blocksFor(p, s)[v] yields undefined, not a throw. */
export function blocksFor(program, slot) {
  const b = program && program.blocks && program.blocks[slot];
  return b && typeof b === "object" ? b : {};
}

/** The mobility list, or an empty list — never undefined. */
export function mobilityFor(program) {
  return program && Array.isArray(program.mobility) ? program.mobility : [];
}
