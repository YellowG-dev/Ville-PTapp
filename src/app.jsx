import React, { useState, useEffect, useMemo, useCallback, useRef, createContext, useContext } from "react";
import { flushSync } from "react-dom";
import {
  Dumbbell, Wind, Flower2, Check, ExternalLink, ChevronDown, ChevronLeft,
  ChevronRight, Settings2, Flame, CalendarDays, Repeat, X, Heart, Ban,
} from "lucide-react";
import {
  LineChart, Line, ComposedChart, BarChart, Bar, XAxis, YAxis, Tooltip, CartesianGrid, ResponsiveContainer, ReferenceLine,
} from "recharts";

import {
  PROGRAM as COMPILED_PROGRAM, THEME, makeTheme, DEFAULT_THEME_ID, ProgramView, CLIENT_LABEL, CLIENT_NAME, STORAGE_PREFIX,
  START_DATE, RAMP_WEEKS, APP_VERSION,
} from "./config.jsx";
// Slot metadata and blocks are read off PROGRAM, never off the compiled file, so
// a delivered definition is the single source of truth. blocksFor/slotMetaFor/
// slotOptionsFor also mean an unknown slot degrades instead of throwing.
// (MOBILITY was imported here but never used — config.jsx's ProgramView owns it.)
import {
  blocksFor, slotMetaFor, slotOptionsFor, slotHasChoices, NON_CARDIO_SLOTS,
} from "./core/program-schema.js";
// The Program tab rendered from the definition. Preferred whenever the active
// programme carries a programView; config.jsx's hand-written ProgramView stays
// as the fallback for a programme that does not.
import { GeneratedProgramView } from "./core/program-view.jsx";
import {
  activeProgramAtStartup, refreshPrograms, cachedRows, makeProgramResolver,
} from "./core/programs.js";

import {
  resolveSchedule, buildSections, buildHistoryRows, isTaskDone, countableTasks,
  computeSeries, computeRollingTotal, targetMet,
  suggestDeloadWeek, resolveTesting, SKIP_REASONS, dateKey, daysBetween, getISOWeek,
  loadKeyFor, labelForLoadKey, groupLoadKeysByName, lastLoadsByMovement, slugify, stepsAutoTicks,
  breakStatesFor,
} from "./core/engine.js";
import { shownBreak } from "./core/break-rule.js";
import { THEMES, THEME_IDS } from "./core/themes.js";
import { variantsFor, PATTERNS } from "./core/patterns.js";
import { strengthSeries, knownMovements, suggestMovements, canonicalName, lastDoneLabel } from "./core/movements.js";
import { computeStreak, buildHeatmapCells } from "./core/stats.js";
import { createStore, localStorageAdapter } from "./core/storage.js";
import { removeActivityOverride } from "./core/overrides.js";
import { isConfigured, currentUser, onAuthChange, sendMagicLink, verifyCode, signOut,
         getCoachSharing, setCoachSharing,
         fetchConsents, giveConsent, withdrawConsent } from "./core/supabase.js";
import {
  configureSync, pullAndMerge, queueLogDay, queueOverrideChanges,
  queueSettings, flushNow, watchConnectivity, setUploadsAllowed,
} from "./core/sync.js";
import { CONSENT_TEXTS, NOTICE_URL, consentState } from "./core/consent.js";
import {
  matchDay, activityFromWorkout, zoneBpm, zoneForHr, usesWatchZones, weeklyCardioMinutes, isCardioActivity,
  plannedChanged, extrasSubtitle, resultWritesFromWorkout,
} from "./core/cardio.js";
import {
  loadWearables, connectUrl, syncVendor, buildRecovery, connectionLabel, loadGarminStatus, garminLabel, loadGarminData, loadFood, loadReviews, clearReview, fmtSleep, fmtNum,
} from "./core/wearables.js";
import { foodByDay, foodFills, withFills, withoutMark, isFilled, foodLabel } from "./core/food.js";
import { readReviews, cardReview, pastReviews, weekLabel } from "./core/weekly-review.js";
import { zonesOn, vo2Points, batterySeries, weeklyZoneMinutes } from "./core/garmin.js";

/* --------------------------------- Config -------------------------------- */

// The theme used to be destructured HERE, at module scope, which resolved it
// exactly once when the bundle loaded. Nothing could change at runtime, so a
// switcher was impossible. It now arrives through context and each component
// destructures the same names from useTheme(), which is why all 315 existing
// call sites are untouched — only the binding moved.
//
// OK_COLOR moved into the theme object too (see buildTheme in core/themes.js);
// it derived from CATS, which is now per-theme data.
const ThemeContext = createContext(THEME);

/** Every colour, font and tint in the app. Call it first in a component. */
function useTheme() {
  return useContext(ThemeContext);
}

const store = createStore(localStorageAdapter(), STORAGE_PREFIX);

/* ------------------------------ The programme ----------------------------- */
// Resolved ONCE here, synchronously, from the localStorage cache — the same move
// the theme made when it went to context: only the binding changes, so every
// existing PROGRAM reference below is untouched.
//
// Synchronous on purpose. The app has to render the right session in a gym
// basement, offline, signed out, before any fetch could return. A delivered
// definition that fails validation is discarded here and the compiled file is
// used instead, so a bad publish cannot render a broken day.
//
// It is deliberately NOT re-resolved while the app is open: a client reading
// today's session must not have it change under them. refreshPrograms() caches
// what it finds and reports it; the new programme applies on the next open.
const PROGRAM_SOURCE = activeProgramAtStartup(COMPILED_PROGRAM, STORAGE_PREFIX, {
  clientName: CLIENT_NAME,
});
const PROGRAM = PROGRAM_SOURCE.program;

// The programme in force on any GIVEN date, not just today. PROGRAM above stays
// what the app IS running; this is what a particular day should be judged by.
//
// Without it, a day logged under Block 1 was re-scored against Block 2 the
// moment Block 2 started, and the Calendar painted every past day with the
// current programme's sessions. Everything below that renders or scores a
// specific date takes this; everything that describes the app as it is now —
// the Program tab, the chart config, the legend — keeps taking PROGRAM.
//
// Built from the same cache, once, synchronously, for the same reason: offline,
// signed out, before any fetch could return. No userId: it is only known
// asynchronously, and the fetch already filters by it.
const programForDate = makeProgramResolver({
  compiled: COMPILED_PROGRAM, prefix: STORAGE_PREFIX, clientName: CLIENT_NAME,
});

// Exercise id -> its name in the running programme (old blocks are kept, so old
// ids still resolve). Falls back to the id itself. Shared by the Progress
// dropdown and the swap "Last: …" fallback so both group movements the same way.
function strengthNameFor(id) {
  for (const block of Object.values(blocksFor(PROGRAM, "strength"))) {
    const ex = block.exercises.find((e) => e.id === id);
    if (ex) return ex.name;
  }
  return id;
}

// ==time-input:start
// Number entry. Plain numbers behave exactly as before (comma or dot decimal).
// Entries containing ":" are durations: "m:ss" or "h:mm:ss", stored as
// MINUTES (e.g. "42:30" -> 42.5, "1:45:12" -> 105.2). Before this, parseFloat
// read "42:30" as 42 and silently dropped the seconds.
// A number task whose program unit is exactly "h:mm:ss" (TIME_UNIT) gets the
// full keyboard (the iOS decimal pad has no ":" key) and shows its stored
// minutes back in the same format.
const TIME_UNIT = "h:mm:ss";

function parseNumberInput(raw) {
  const t = String(raw ?? "").trim();
  if (t === "") return null;
  if (t.includes(":")) {
    const parts = t.split(":");
    if (parts.length < 2 || parts.length > 3) return null;
    const last = parts[parts.length - 1].replace(",", ".");
    if (!parts.slice(0, -1).every((p) => /^\d+$/.test(p)) || !/^\d+(\.\d+)?$/.test(last)) return null;
    const nums = parts.slice(0, -1).map(Number);
    const sec = Number(last);
    if (sec >= 60) return null;
    let minutes;
    if (nums.length === 2) {
      if (nums[1] >= 60) return null;
      minutes = nums[0] * 60 + nums[1] + sec / 60;
    } else {
      minutes = nums[0] + sec / 60;
    }
    return Math.round(minutes * 10000) / 10000;
  }
  const n = parseFloat(t.replace(",", "."));
  return isNaN(n) ? null : n;
}

function formatTime(minutes) {
  const total = Math.round(minutes * 60);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const sec = String(total % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}
// ==time-input:end

/* ------------------------------- Cardio UI -------------------------------- */
// Formatting for cardio targets and recorded workouts, plus the split of a
// day's wearable matches into "planned and loggable" and "recorded". The
// matching and zone maths live in core/cardio.js; nothing here stores a pace.

function fmtMin(m) {
  const n = Math.round(m);
  return n >= 60 ? `${Math.floor(n / 60)} h ${String(n % 60).padStart(2, "0")} min` : `${n} min`;
}
const fmtKm = (k) => `${Math.round(k * 100) / 100} km`;

/** Zone label, with its bpm range when max HR (or the watch's own zones) is known. null if the id is unknown. */
function zoneText(zoneId, hrMax, program, watchZones) {
  const z = (Array.isArray(program.hrZones) ? program.hrZones : []).find((zz) => zz.id === zoneId);
  if (!z) return null;
  const b = zoneBpm(zoneId, hrMax, program, watchZones);
  return b ? `${z.label} (${b.lo}\u2013${b.hi} bpm)` : z.label;
}

/** The planned target on a block, as short strings. Absent fields are skipped. */
function cardioTargetParts(c, hrMax, program, watchZones) {
  const out = [];
  if (c.durationMin) out.push(fmtMin(c.durationMin));
  if (c.distanceKm) out.push(fmtKm(c.distanceKm));
  const avg = c.zoneAvg && zoneText(c.zoneAvg, hrMax, program, watchZones);
  if (avg) out.push(`avg ${avg}`);
  const mx = c.zoneMax && zoneText(c.zoneMax, hrMax, program, watchZones);
  if (mx) out.push(`max ${mx}`);
  if (c.pace) out.push(`${c.pace} /km`);
  return out;
}

/** What a logged extra shows. The zone comes from avg HR and needs a max HR or the watch's zones; never guessed. */
function extraDetail(a, hrMax, program, watchZones) {
  const out = [];
  if (typeof a.durationMin === "number") out.push(fmtMin(a.durationMin));
  if (typeof a.distanceKm === "number") out.push(fmtKm(a.distanceKm));
  if (typeof a.hrAvg === "number") out.push(`avg ${Math.round(a.hrAvg)} bpm`);
  if (typeof a.hrMax === "number") out.push(`max ${Math.round(a.hrMax)} bpm`);
  const z = zoneForHr(a.hrAvg, hrMax, program, watchZones);
  if (z) out.push(z.label);
  if (!isCardioActivity(a)) out.push("not cardio");
  return out.join(" \u00b7 ");
}

function workoutSummary(w, program) {
  const out = [activityFromWorkout(w, program).name];
  if (w.duration_minutes != null) out.push(fmtMin(Number(w.duration_minutes)));
  if (w.distance_km != null) out.push(fmtKm(Number(w.distance_km)));
  if (w.hr_avg != null) out.push(`avg ${Math.round(Number(w.hr_avg))} bpm`);
  if (w.hr_max != null) out.push(`max ${Math.round(Number(w.hr_max))} bpm`);
  return out.join(" \u00b7 ");
}

/**
 * matchDay() for one date, with each planned match checked for somewhere to
 * put its minutes: the block must declare a `cardio.durationTaskId` that is a
 * number task. A planned match with nowhere to go is offered as a recorded
 * extra instead. Unconfirmed workouts count for nothing either way.
 */
function splitMatches(date, info, workouts, program, overrides) {
  const { planned, extras, nonCardio } = matchDay(date, info, workouts || [], program, overrides);
  const bySlot = {};
  const recorded = [...extras];
  // Strength and yoga are logged but are never cardio. When the day has that slot
  // scheduled (and is not a skip day) the session is offered in that block and
  // OK records it ON that block (an activities[] entry with `slot` + `block`:
  // duration and HR, no tick, no cardio minutes). Otherwise it goes under
  // Recorded and Confirm writes a `kind: <slot>` extra that counts for no
  // cardio minutes.
  const nonCardioOnPlan = {};
  for (const { workout, slot } of nonCardio) {
    if (info && info.slots && info.slots[slot]) (nonCardioOnPlan[slot] = nonCardioOnPlan[slot] || []).push(workout);
    else recorded.push(workout);
  }
  for (const [slot, w] of Object.entries(planned)) {
    const block = blocksFor(program, slot)[info.slots[slot]];
    const taskId = block && block.cardio && block.cardio.durationTaskId;
    const task = taskId && (block.exercises || []).find((e) => e.id === taskId);
    if (task && task.type === "number" && Number(w.duration_minutes) > 0) bySlot[slot] = { workout: w, taskId, block };
    else recorded.push(w);
  }
  return { planned: bySlot, recorded, nonCardioOnPlan };
}

/** "Yoga · not cardio" for a strength or yoga workout, else the plain recorded label. */
const recordedLabel = (w, program) => {
  const act = activityFromWorkout(w, program);
  return act.kind ? `${act.name} \u00b7 not cardio` : "Recorded, not planned";
};

/** The offer(s) for a recorded strength or yoga session on a day that plans one. OK records it onto the block. */
function NonCardioOffers({ workouts, program, color, onAck }) {
  return (workouts || []).map((w) => (
    <div key={`${w.vendor}:${w.vendor_session_id}`} className="mt-2">
      <WorkoutOffer label={`Recorded ${activityFromWorkout(w, program).name.toLowerCase()} session${w.vendor ? ` \u00b7 ${w.vendor}` : ""}`}
                    text={workoutSummary(w, program)} color={color}
                    confirmLabel="OK" onConfirm={() => onAck(w)} />
    </div>
  ));
}

const fmtClock = (m) => `${Math.floor(Math.round(m) / 60)}:${String(Math.round(m) % 60).padStart(2, "0")}`;

/** A recorded wearable session shown inside the planned block it was recorded onto. */
function SessionLines({ sessions, slot, color }) {
  const { BG, BORDER, TEXT_MUTED, TEXT_PRIMARY } = useTheme();
  const mine = (sessions || []).filter((a) => a && a.slot === slot);
  if (!mine.length) return null;
  return mine.map((a) => {
    const vendor = a.workout && a.workout.vendor;
    const parts = ["Session"];
    if (typeof a.durationMin === "number") parts.push(fmtClock(a.durationMin));
    if (typeof a.hrAvg === "number") parts.push(`avg ${Math.round(a.hrAvg)}`);
    if (typeof a.hrMax === "number") parts.push(`max ${Math.round(a.hrMax)}`);
    if (vendor) parts.push(vendor.charAt(0).toUpperCase() + vendor.slice(1));
    return (
      <div key={a.id} style={{ borderColor: BORDER, background: BG, borderLeftColor: color }} className="rounded-lg border border-l-4 px-3 py-2 mt-2">
        <p style={{ color: TEXT_PRIMARY }} className="text-xs font-medium">{parts.join(" \u00b7 ")}</p>
        {a.block && <p style={{ color: TEXT_MUTED }} className="text-[10px] mt-0.5">Recorded by your watch</p>}
      </div>
    );
  });
}

/**
 * Confirm / Dismiss for one wearable workout. Without `onDismiss` only the one
 * button shows — a recorded gym session on a planned strength day has nothing
 * to choose between, so it gets a single "OK" (decided by John, 1 Oct 2026).
 */
function WorkoutOffer({ label, text, confirmLabel, onConfirm, onDismiss, color, dismissLabel }) {
  const { BG, BORDER, TEXT_MUTED, TEXT_SECONDARY, TEXT_PRIMARY, ON_ACCENT } = useTheme();
  return (
    <div style={{ borderColor: BORDER, background: BG }} className="rounded-lg border px-3 py-2">
      <p style={{ color: TEXT_MUTED }} className="text-[10px] uppercase tracking-wide">{label}</p>
      <p style={{ color: TEXT_PRIMARY }} className="text-xs font-medium mt-0.5">{text}</p>
      <div className="flex gap-2 mt-2">
        <button onClick={onConfirm} style={{ background: color, color: ON_ACCENT }}
                className="text-[11px] font-semibold px-3 py-1 rounded-lg">{confirmLabel || "Confirm"}</button>
        {onDismiss && (
          <button onClick={onDismiss} style={{ color: TEXT_SECONDARY, borderColor: BORDER }}
                  className="text-[11px] font-semibold px-3 py-1 rounded-lg border">{dismissLabel || "Dismiss"}</button>
        )}
      </div>
    </div>
  );
}

/** The label every paused session and exercise carries. Muted on purpose: a break is not a fault. */
function BreakBadge() {
  const { CATS, BADGE } = useTheme();
  return (
    <span data-break-badge=""
          style={{ background: BADGE.neutral.tint, color: CATS.check.color, borderColor: BADGE.neutral.border }}
          className="text-[10px] px-1.5 py-0.5 rounded-full border font-medium shrink-0 whitespace-nowrap">On a break</span>
  );
}

const breakDate = (dstr) => {
  const [y, m, d] = dstr.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" });
};

/** The sessions that open last, by name: "Run", "Run and Ski". */
function lastNames(rule, program) {
  const names = [
    ...(rule.lastSlots || []).map((s) => slotMetaFor(program, s).label),
    ...(rule.lastBlocks || []).map((at) => {
      const i = at.indexOf("/");
      return blocksFor(program, at.slice(0, i))[at.slice(i + 1)]?.label;
    }),
  ].filter(Boolean);
  const text = names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}` : names[0];
  return { text: text || "The last sessions", one: names.length === 1 };
}

/**
 * What the break rule (core/break-rule.js) means for the day on screen: one
 * sentence, and while the last sessions wait for the first step, its buttons.
 */
function BreakBanner({ rule, state, program, dayKey, picked, onPick }) {
  const { CARD, BORDER, ACCENT, TEXT_SECONDARY, TEXT_MUTED, ON_ACCENT, FONT_DISPLAY } = useTheme();
  if (!rule || state.phase === "none") return null;
  const last = lastNames(rule, program);
  const low = `${rule.releaseAt} or lower`;
  const text = state.phase === "break"
    ? (dayKey < state.earliest
      ? `On a break until at least ${breakDate(state.earliest)}, and until you log ${low}.`
      : `Opens when you log ${low}.`)
    : state.phase === "ease"
      ? `${last.text} ${last.one ? "opens" : "open"} after the first step and a score of ${low} the next day.`
      : `${last.text} ${last.one ? "is" : "are"} off until you log ${low}.`;
  const options = (rule.test && rule.test.options) || [];
  // Done on an earlier day: nothing left to press here.
  const buttons = state.phase === "ease" && options.length > 0 && (!state.test || state.test === dayKey);
  return (
    <div data-break-banner={state.phase} className="px-4 max-w-md mx-auto mb-3">
      <div style={{ background: CARD, borderColor: BORDER, borderLeftColor: ACCENT }} className="rounded-2xl border border-l-4 px-4 py-3">
        <h2 style={{ fontFamily: FONT_DISPLAY }} className="text-sm font-semibold">{rule.title || "Break"}</h2>
        <p style={{ color: TEXT_SECONDARY }} className="text-xs mt-1">{text}</p>
        {state.phase === "ease" && state.test && (
          <p style={{ color: TEXT_SECONDARY }} className="text-xs mt-1">First step done {breakDate(state.test)}.</p>
        )}
        {buttons && (
          <div className="mt-2">
            <p style={{ color: TEXT_MUTED }} className="text-[11px]">{rule.test.label}</p>
            <div className="flex gap-1.5 mt-1 flex-wrap">
              {options.map((o) => {
                const on = picked === o.value;
                return (
                  <button key={o.value} aria-pressed={on} onClick={() => onPick(on ? null : o.value)}
                          style={{ background: on ? ACCENT : "transparent", color: on ? ON_ACCENT : TEXT_SECONDARY, borderColor: on ? ACCENT : BORDER }}
                          className="text-xs font-semibold px-3 py-1.5 rounded-lg border">{o.label}</button>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/** An idea's title as a sentence: with a full stop, unless it already ends like one. */
const asSentence = (title) => (/[.!?]$/.test(title) ? title : `${title}.`);

/**
 * Everything in a weekly review after its summary. Today and Progress both draw it
 * with this. Plain text throughout, and a part with nothing in it is not drawn.
 */
function ReviewText({ review, theme }) {
  const { TEXT_SECONDARY, TEXT_PRIMARY } = theme;
  const part = (title, body) => (
    <div className="mt-3">
      <h3 style={{ color: TEXT_PRIMARY }} className="text-xs font-semibold">{title}</h3>
      {body}
    </div>
  );
  const points = (list) => (
    <ul className="list-disc pl-4 mt-1 space-y-1">{list.map((t, i) => <li key={i}>{t}</li>)}</ul>
  );
  return (
    <div data-review-text="" style={{ color: TEXT_SECONDARY }} className="text-xs leading-relaxed">
      {review.good.length > 0 && part("What went well", points(review.good))}
      {review.stand.length > 0 && part("Where you stand", points(review.stand))}
      {review.last && part("Last week's ideas", <p className="mt-1">{review.last}</p>)}
      {review.ideas.length > 0 && part("Ideas for this week", (
        <ol className="list-decimal pl-4 mt-1 space-y-1">
          {review.ideas.map((idea, i) => (
            <li key={i}>
              <span style={{ color: TEXT_PRIMARY }} className="font-semibold">{asSentence(idea.title)}</span>
              {idea.text && ` ${idea.text}`}
            </li>
          ))}
        </ol>
      ))}
      {review.pick && (
        <p className="mt-3">
          <span style={{ color: TEXT_PRIMARY }} className="font-semibold">If you only do one: {asSentence(review.pick.title)}</span>
          {review.pick.why && ` ${review.pick.why}`}
        </p>
      )}
    </div>
  );
}

/** The newest weekly review on top of Today, until Done. Starts closed. */
function WeekReviewCard({ review, theme, onDone }) {
  const { CARD, BORDER, ACCENT, TEXT_SECONDARY, TEXT_MUTED, ON_ACCENT, FONT_DISPLAY } = theme;
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const done = async () => {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    const saved = await onDone(review.week);
    setBusy(false);
    setFailed(!saved);
  };
  // The filled button is the next step: Read while closed, Done once it is open.
  // Both have a border, so neither changes size when they trade places.
  const filled = { background: ACCENT, color: ON_ACCENT, borderColor: ACCENT };
  const outlined = { borderColor: BORDER };
  return (
    <div data-week-review={review.week} style={{ background: CARD, borderColor: BORDER, borderLeftColor: ACCENT }}
         className="rounded-2xl border border-l-4 px-4 py-3 mt-3 break-words">
      <div className="flex items-baseline justify-between gap-2">
        <h2 style={{ fontFamily: FONT_DISPLAY }} className="text-sm font-semibold">Your week</h2>
        <span style={{ color: TEXT_MUTED }} className="text-[11px] shrink-0">{weekLabel(review.week)}</span>
      </div>
      <p style={{ color: TEXT_SECONDARY }} className="text-xs mt-1">{review.summary}</p>
      {open
        ? <ReviewText review={review} theme={theme} />
        : review.pick && (
          <p style={{ color: TEXT_SECONDARY }} className="text-xs mt-1">If you only do one: {review.pick.title}</p>
        )}
      <div className="flex gap-1.5 mt-3">
        <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open}
                style={open ? outlined : filled}
                className="flex-1 min-h-[44px] text-xs font-semibold rounded-lg border">{open ? "Close" : "Read"}</button>
        <button type="button" onClick={done} disabled={busy} aria-busy={busy}
                style={{ ...(open ? filled : outlined), opacity: busy ? 0.6 : 1 }}
                className="flex-1 min-h-[44px] text-xs font-semibold rounded-lg border">{busy ? "Saving…" : "Done"}</button>
      </div>
      {failed && (
        <p role="alert" style={{ color: ACCENT }} className="text-[11px] mt-2">
          Could not save. Try again when you are online.
        </p>
      )}
    </div>
  );
}

/** One earlier review in Progress: week and summary, a tap shows the rest. */
function PastReview({ review, theme }) {
  const { TEXT_SECONDARY, TEXT_MUTED } = theme;
  const [open, setOpen] = useState(false);
  return (
    <div data-past-review={review.week} className="break-words">
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open}
              className="w-full min-h-[44px] text-left flex items-center justify-between gap-2">
        <span className="min-w-0">
          <span style={{ color: TEXT_MUTED }} className="block text-[11px]">{weekLabel(review.week)}</span>
          <span style={{ color: TEXT_SECONDARY }} className="block text-xs mt-0.5">{review.summary}</span>
        </span>
        <ChevronDown size={16} style={{ color: TEXT_MUTED, transform: open ? "rotate(180deg)" : "none", transition: "transform 200ms", flexShrink: 0 }} />
      </button>
      {open && <ReviewText review={review} theme={theme} />}
    </div>
  );
}

function FontImport() {
  const { BG, CARD, BORDER, TEXT_PRIMARY, TEXT_SECONDARY, TEXT_MUTED, ACCENT, ACCENT_2,
          HEAT_RGB, FONT_DISPLAY, FONT_BODY, FONT_MONO, FONT_IMPORT, CATS, OK_COLOR,
          ON_ACCENT, KNOB, TINT, BADGE } = useTheme();
  return (
    <style>{`
      @import url('${FONT_IMPORT}');
      html, body, #root { background: ${BG}; min-height: 100%; }
      body { margin: 0; -webkit-tap-highlight-color: transparent; }
    `}</style>
  );
}

/* -------------------------------- Helpers -------------------------------- */

function weeksSinceStart(date) {
  return Math.floor(daysBetween(START_DATE, date) / 7);
}
function isRampWeek(date) {
  const w = weeksSinceStart(date);
  return w >= 0 && w < RAMP_WEEKS;
}
function setCountFor(task, ramp) {
  if (task.sets == null) return 0;
  return ramp ? Math.max(1, task.sets - 1) : task.sets;
}

/* ------------------------------- Consents -------------------------------- */
// Step 10 Phase 3. The consent texts themselves are in core/consent.js (shared
// with the Coach, verbatim, versioned). These are the words around them, in the
// two languages the consents are recorded in.

function defaultConsentLang() {
  try {
    const l = (typeof navigator !== "undefined" && navigator.language) || "";
    return /^fi/i.test(l) ? "fi" : "en";
  } catch (e) {
    return "en";
  }
}

function fmtConsentDate(v) {
  const d = new Date(v || "");
  if (isNaN(d.getTime())) return "—";
  return `${d.getDate()}.${d.getMonth() + 1}.${d.getFullYear()}`;
}

const CONSENT_UI = {
  en: {
    title: "Your consent",
    changedTitle: "The consent texts have changed",
    intro: "Your training log is saved to your account and shared with your coach only with your consent.",
    changed: "Please read them and confirm again to keep using your account.",
    notice: "Privacy notice",
    cont: "Continue",
    saving: "Saving…",
    withoutAccount: "Use without an account",
    back: "Back",
    c2Decline:
      "Continuing without wearable consent disconnects Oura / Polar and deletes the wearable history stored in the app. Your data in the Oura or Polar app is not affected.",
    disconnectDelete: "Disconnect and delete",
    declineConfirm:
      "Use the app without an account? You are signed out on this phone. Your training log stays here and the app keeps working, but nothing is saved to your account or shared with your coach.",
    signOut: "Sign out",
    declined: "Signed out. The app works on this phone without an account.",
    c2AskIntro: "Connecting Oura or Polar needs your consent first.",
    given: (d) => `Given ${d}`,
    outdated: (d, v) => `Given ${d} on an older text (${v}). Confirm again to continue.`,
    withdrawn: (d) => `Withdrawn ${d}`,
    none: "Not given",
    withdraw: "Withdraw",
    withdrawC1:
      "This ends coaching. Your coach loses access now, wearable connections and the wearable history in the app are deleted, and you are signed out. Your training log stays on this phone. Data in the cloud is deleted 6 months after coaching ends, or earlier on request: juha@yellowg.fi.",
    withdrawC2:
      "This disconnects Oura and Polar and deletes the wearable history stored in the app. Your data in the Oura or Polar app is not affected.",
    withdrawC1Go: "Withdraw and sign out",
    withdrawC2Go: "Withdraw and delete",
    withdrawnC1: "Consent withdrawn and coaching ended. You are signed out; your training log is still on this phone.",
    unknown: "Your consents could not be checked. Nothing is uploaded until they are; the app tries again when it is back online.",
  },
  fi: {
    title: "Suostumuksesi",
    changedTitle: "Suostumustekstit ovat muuttuneet",
    intro: "Harjoitustietosi tallennetaan tilillesi ja jaetaan valmentajallesi vain suostumuksellasi.",
    changed: "Lue ne ja vahvista uudelleen, jotta voit jatkaa tilisi käyttöä.",
    notice: "Tietosuojaseloste",
    cont: "Jatka",
    saving: "Tallennetaan…",
    withoutAccount: "Käytä ilman tiliä",
    back: "Takaisin",
    c2Decline:
      "Jos jatkat ilman älylaitesuostumusta, Oura- / Polar-yhteys katkaistaan ja sovellukseen tallennettu älylaitehistoria poistetaan. Oura- tai Polar-sovelluksessa olevat tietosi eivät muutu.",
    disconnectDelete: "Katkaise ja poista",
    declineConfirm:
      "Käytetäänkö sovellusta ilman tiliä? Sinut kirjataan ulos tällä puhelimella. Harjoituslokisi säilyy täällä ja sovellus toimii edelleen, mutta mitään ei tallenneta tilillesi eikä jaeta valmentajallesi.",
    signOut: "Kirjaudu ulos",
    declined: "Kirjauduttu ulos. Sovellus toimii tällä puhelimella ilman tiliä.",
    c2AskIntro: "Ouran tai Polarin yhdistäminen vaatii ensin suostumuksesi.",
    given: (d) => `Annettu ${d}`,
    outdated: (d, v) => `Annettu ${d} vanhemmalle tekstille (${v}). Vahvista uudelleen jatkaaksesi.`,
    withdrawn: (d) => `Peruutettu ${d}`,
    none: "Ei annettu",
    withdraw: "Peruuta",
    withdrawC1:
      "Tämä päättää valmennuksen. Valmentajasi menettää pääsyn tietoihisi heti, älylaiteyhteydet ja sovellukseen tallennettu älylaitehistoria poistetaan, ja sinut kirjataan ulos. Harjoituslokisi säilyy tällä puhelimella. Pilvessä olevat tiedot poistetaan 6 kuukauden kuluttua valmennuksen päättymisestä tai aiemmin pyynnöstä: juha@yellowg.fi.",
    withdrawC2:
      "Tämä katkaisee Oura- ja Polar-yhteydet ja poistaa sovellukseen tallennetun älylaitehistorian. Oura- tai Polar-sovelluksessa olevat tietosi eivät muutu.",
    withdrawC1Go: "Peruuta ja kirjaudu ulos",
    withdrawC2Go: "Peruuta ja poista",
    withdrawnC1: "Suostumus peruutettu ja valmennus päättynyt. Sinut on kirjattu ulos; harjoituslokisi on yhä tällä puhelimella.",
    unknown: "Suostumuksiasi ei voitu tarkistaa. Mitään ei lähetetä ennen kuin ne on tarkistettu; sovellus yrittää uudelleen, kun yhteys palaa.",
  },
};

// These five take the live theme as a prop from AppInner (its useTheme() value),
// so a theme switch reaches them like everything else.
function ConsentLangSwitch({ theme, lang, onLang }) {
  const { BORDER, ACCENT, ON_ACCENT, TEXT_SECONDARY } = theme;
  return (
    <div className="flex shrink-0 gap-1" role="group" aria-label="Language / Kieli">
      {["fi", "en"].map((l) => (
        <button key={l} type="button" onClick={() => onLang(l)} aria-pressed={lang === l}
                style={{ background: lang === l ? ACCENT : "transparent", color: lang === l ? ON_ACCENT : TEXT_SECONDARY,
                         borderColor: BORDER }}
                className="text-[11px] font-semibold px-2 py-1 rounded-lg border">
          {l.toUpperCase()}
        </button>
      ))}
    </div>
  );
}

function ConsentBox({ theme, code, lang, checked, onChange }) {
  const { CARD, BORDER, ACCENT, TEXT_SECONDARY } = theme;
  const text = CONSENT_TEXTS[code];
  return (
    <label style={{ background: CARD, borderColor: checked ? ACCENT : BORDER }}
           className="block rounded-2xl border p-3 mt-3 cursor-pointer">
      <span className="flex items-start gap-2.5">
        <input type="checkbox" data-consent={code} checked={checked}
               onChange={(e) => onChange(e.target.checked)}
               style={{ accentColor: ACCENT }} className="mt-0.5 w-4 h-4 shrink-0" />
        <span className="min-w-0">
          <span className="block text-sm font-semibold">{text[`title_${lang}`]}</span>
          <span style={{ color: TEXT_SECONDARY }} className="block text-xs mt-1 leading-relaxed">{text[lang]}</span>
        </span>
      </span>
    </label>
  );
}

function ConsentConfirm({ theme, text, backLabel, goLabel, onBack, onGo, busy }) {
  const { CARD, BORDER, ACCENT, ON_ACCENT } = theme;
  return (
    <div role="alertdialog" style={{ background: CARD, borderColor: ACCENT }} className="rounded-2xl border p-3 mt-4">
      <p className="text-xs leading-relaxed">{text}</p>
      <div className="flex gap-1.5 mt-3">
        <button type="button" onClick={onBack} disabled={busy} style={{ borderColor: BORDER }}
                className="flex-1 text-xs font-semibold py-2 rounded-lg border">{backLabel}</button>
        <button type="button" onClick={onGo} disabled={busy}
                style={{ background: ACCENT, color: ON_ACCENT, opacity: busy ? 0.6 : 1 }}
                className="flex-1 text-xs font-semibold py-2 rounded-lg">{goLabel}</button>
      </div>
    </div>
  );
}

// Full screen, over the app, signed in only. Shown when C1 is not current;
// answered once. Declining signs out and leaves the log on the phone.
function ConsentScreen({ theme, lang, onLang, outdated, showC2, busy, error, onAccept, onDecline }) {
  const { BG, TEXT_PRIMARY, TEXT_SECONDARY, ACCENT, ON_ACCENT, BORDER, FONT_DISPLAY, FONT_BODY } = theme;
  const t = CONSENT_UI[lang];
  const [c1, setC1] = useState(false);
  const [c2, setC2] = useState(false);
  const [ask, setAsk] = useState(null); // "c2" | "decline" | null
  const proceed = () => {
    if (!c1 || busy) return;
    if (showC2 && !c2) { setAsk("c2"); return; }
    onAccept({ c2: showC2 && c2, dropWearables: false });
  };
  return (
    <div role="dialog" aria-modal="true" aria-labelledby="consent-title" data-consent-screen=""
         style={{ background: BG, color: TEXT_PRIMARY, fontFamily: FONT_BODY }}
         className="fixed inset-0 z-50 overflow-y-auto">
      <div className="max-w-md mx-auto px-4 pt-6 pb-10">
        <div className="flex items-start justify-between gap-3">
          <h2 id="consent-title" style={{ fontFamily: FONT_DISPLAY }} className="text-xl font-bold">
            {outdated ? t.changedTitle : t.title}
          </h2>
          <ConsentLangSwitch theme={theme} lang={lang} onLang={onLang} />
        </div>
        <p style={{ color: TEXT_SECONDARY }} className="text-xs mt-2 leading-relaxed">
          {t.intro}{" "}
          <a href={NOTICE_URL} target="_blank" rel="noopener noreferrer" style={{ color: ACCENT }}
             className="underline">{t.notice}</a>
        </p>
        {outdated && <p style={{ color: TEXT_SECONDARY }} className="text-xs mt-1 leading-relaxed">{t.changed}</p>}

        <ConsentBox theme={theme} code="C1" lang={lang} checked={c1} onChange={setC1} />
        {showC2 && <ConsentBox theme={theme} code="C2" lang={lang} checked={c2} onChange={(v) => { setC2(v); setAsk(null); }} />}

        {error && <p role="alert" style={{ color: ACCENT }} className="text-xs mt-3">{error}</p>}

        {ask === "c2" ? (
          <ConsentConfirm theme={theme} text={t.c2Decline} backLabel={t.back} goLabel={t.disconnectDelete} busy={busy}
                          onBack={() => setAsk(null)} onGo={() => onAccept({ c2: false, dropWearables: true })} />
        ) : ask === "decline" ? (
          <ConsentConfirm theme={theme} text={t.declineConfirm} backLabel={t.back} goLabel={t.signOut} busy={busy}
                          onBack={() => setAsk(null)} onGo={onDecline} />
        ) : (
          <div className="mt-4 space-y-2">
            <button type="button" onClick={proceed} disabled={!c1 || busy}
                    style={{ background: ACCENT, color: ON_ACCENT, opacity: !c1 || busy ? 0.5 : 1 }}
                    className="w-full text-sm font-semibold py-2.5 rounded-xl">
              {busy ? t.saving : t.cont}
            </button>
            <button type="button" onClick={() => setAsk("decline")} disabled={busy}
                    style={{ borderColor: BORDER, color: TEXT_SECONDARY }}
                    className="w-full text-xs font-semibold py-2 rounded-xl border">
              {t.withoutAccount}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

// Connect without a current C2: the C2 text first, ticked, then the connect.
function C2Prompt({ theme, vendor, lang, onLang, busy, error, onBack, onGive }) {
  const { BG, CARD, BORDER, TEXT_PRIMARY, TEXT_SECONDARY, ACCENT, ON_ACCENT, FONT_DISPLAY, FONT_BODY } = theme;
  const t = CONSENT_UI[lang];
  const [ok, setOk] = useState(false);
  return (
    <div role="dialog" aria-modal="true" aria-labelledby="c2-title" data-c2-prompt=""
         style={{ background: BG, fontFamily: FONT_BODY }}
         className="fixed inset-0 z-50 overflow-y-auto flex items-start justify-center px-4 py-10">
      <div style={{ background: BG, borderColor: BORDER, color: TEXT_PRIMARY }} className="w-full max-w-md rounded-2xl border p-4">
        <div className="flex items-start justify-between gap-3">
          <h2 id="c2-title" style={{ fontFamily: FONT_DISPLAY }} className="text-base font-bold">
            {vendor === "polar" ? "Polar" : "Oura"}
          </h2>
          <ConsentLangSwitch theme={theme} lang={lang} onLang={onLang} />
        </div>
        <p style={{ color: TEXT_SECONDARY }} className="text-xs mt-1">
          {t.c2AskIntro}{" "}
          <a href={NOTICE_URL} target="_blank" rel="noopener noreferrer" style={{ color: ACCENT }}
             className="underline">{t.notice}</a>
        </p>
        <ConsentBox theme={theme} code="C2" lang={lang} checked={ok} onChange={setOk} />
        {error && <p role="alert" style={{ color: ACCENT }} className="text-xs mt-3">{error}</p>}
        <div className="flex gap-1.5 mt-4">
          <button type="button" onClick={onBack} disabled={busy} style={{ borderColor: BORDER, background: CARD }}
                  className="flex-1 text-xs font-semibold py-2 rounded-lg border">{t.back}</button>
          <button type="button" onClick={onGive} disabled={!ok || busy}
                  style={{ background: ACCENT, color: ON_ACCENT, opacity: !ok || busy ? 0.5 : 1 }}
                  className="flex-1 text-xs font-semibold py-2 rounded-lg">{busy ? t.saving : t.cont}</button>
        </div>
      </div>
    </div>
  );
}

/* ---------------------------------- App ---------------------------------- */

function AppInner({ setThemeId }) {
  const { BG, CARD, BORDER, TEXT_PRIMARY, TEXT_SECONDARY, TEXT_MUTED, ACCENT, ACCENT_2,
          HEAT_RGB, FONT_DISPLAY, FONT_BODY, FONT_MONO, FONT_IMPORT, CATS, OK_COLOR,
          ON_ACCENT, KNOB, TINT, BADGE } = useTheme();
  const today = useMemo(() => new Date(), []);
  const todayKey = dateKey(today);

  const [loading, setLoading] = useState(true);
  const [log, setLog] = useState({});
  const [overrides, setOverrides] = useState({});
  const [settings, setSettings] = useState({ gentler: false, hrMax: null, theme: readStoredThemeId() });
  const activeTheme = useTheme(); // the whole object, for ProgramView

  // settings.theme is the single source of truth. It is saved locally and
  // synced to user_settings with the rest of settings; the provider mirrors it.
  useEffect(() => {
    setThemeId(THEMES[settings.theme] ? settings.theme : DEFAULT_THEME_ID);
  }, [settings.theme, setThemeId]);
  const [view, setView] = useState("today");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [dayOffset, setDayOffset] = useState(0);
  const [expanded, setExpanded] = useState({});
  const [sectionOpen, setSectionOpen] = useState({});

  const [loadDrafts, setLoadDrafts] = useState({});
  // null = the box has not been typed in. It then shows the stored note, and a
  // blur writes nothing. See commitNotes.
  const [notesDraft, setNotesDraft] = useState(null);
  const [editingNote, setEditingNote] = useState(null);
  const [exNoteDrafts, setExNoteDrafts] = useState({});
  const [hrMaxDraft, setHrMaxDraft] = useState("");

  const [calYear, setCalYear] = useState(today.getFullYear());
  const [calMonth, setCalMonth] = useState(today.getMonth());
  const [calSelected, setCalSelected] = useState(today);
  const [editingBlock, setEditingBlock] = useState(null);
  const [moveSource, setMoveSource] = useState(null);

  const [backupText, setBackupText] = useState("");

  // Account and sync. All inert when signed out.
  const [authUser, setAuthUser] = useState(null);
  const [syncState, setSyncState] = useState({ status: "offline", pendingCount: 0, lastSyncedAt: null });
  // Set when a refresh finds a newer programme than the one running. It is not
  // applied now — see the PROGRAM_SOURCE comment — so this is what tells the
  // client something is waiting. Phase 8 turns it into a proper notice.
  const [programUpdate, setProgramUpdate] = useState(null);
  // Dismissing the notice hides it for THIS session only — deliberately not
  // persisted. A programme that is still waiting must say so again on the next
  // open; this is not a "seen once" flag.
  const [programNoticeHidden, setProgramNoticeHidden] = useState(false);
  const [emailDraft, setEmailDraft] = useState("");
  const [codeDraft, setCodeDraft] = useState("");
  const [codeSent, setCodeSent] = useState(false);
  const [authMsg, setAuthMsg] = useState("");
  // { linked, enabled } — linked false means no coach, which is not the same
  // as linked with sharing switched off.
  const [sharing, setSharing] = useState({ linked: false, enabled: null });
  const [sharingBusy, setSharingBusy] = useState(false);
  const syncedUserRef = useRef(null);
  // True only once THIS session's pullAndMerge has resolved non-null for the
  // signed-in user. The steps auto-tick waits for it: pullAndMerge lets a
  // pending local day win over the cloud copy, so on a fresh device a tick
  // queued before the merge would replace the client's real cloud day with a
  // one-tick record. Signed out, or a failed pull, leaves it false all session.
  const [cloudMerged, setCloudMerged] = useState(false);

  // Consents (Step 10 Phase 3). Nothing of a signed-in person reaches the cloud
  // until their consents were read and C1 is current on the current text.
  //   status "idle"     signed out, or not checked yet
  //   status "unknown"  the read failed (offline etc.): NO screen, uploads stay
  //                     off, retried when the app is back online or in front.
  //                     A failed read must never lock anyone out of their log.
  //   status "loaded"   rows are this person's consent rows
  const [consent, setConsent] = useState({ uid: null, status: "idle", rows: [] });
  const [consentLang, setConsentLang] = useState(defaultConsentLang);
  const [consentBusy, setConsentBusy] = useState(false);
  const [consentError, setConsentError] = useState("");
  // Wearable connect asked for C2 first: the vendor waiting, or null.
  const [c2Ask, setC2Ask] = useState(null);
  // Settings → Privacy and consents: the withdrawal being confirmed, or null.
  const [withdrawAsk, setWithdrawAsk] = useState(null);
  const consentFetchRef = useRef(null);
  const consentStates = useMemo(() => consentState(consent.rows), [consent.rows]);
  const consentLoaded = Boolean(authUser) && consent.status === "loaded" && consent.uid === authUser.id;
  const c1Current = consentLoaded && consentStates.C1 === "current";
  // Wearable syncing writes the person's vendor data into the cloud, so it needs
  // both: C1 (anything at all) and C2 (wearables specifically).
  const wearAllowed = c1Current && consentStates.C2 === "current";

  // Reads this person's consents and opens or closes the upload gate to match.
  // Stable (no dependencies) so the cloud-sync effect below can call it.
  const checkConsents = useCallback(async (uid) => {
    if (!uid || consentFetchRef.current === uid) return;
    consentFetchRef.current = uid;
    try {
      const r = await fetchConsents();
      // Signed out or switched account while the read was out: not ours.
      if (syncedUserRef.current !== uid) return;
      if (!r.ok) {
        setUploadsAllowed(false);
        setConsent((prev) => (prev.uid === uid && prev.status === "loaded" ? prev : { uid, status: "unknown", rows: [] }));
        return;
      }
      const rows = r.data.filter((row) => row && row.user_id === uid);
      const st = consentState(rows);
      setConsent({ uid, status: "loaded", rows });
      setUploadsAllowed(st.C1 === "current");
      if (st.C1 === "current") flushNow();
    } finally {
      if (consentFetchRef.current === uid) consentFetchRef.current = null;
    }
  }, []);

  // Signed out: there are no consents to know about, and the gate is closed.
  useEffect(() => {
    if (!authUser) {
      setConsent({ uid: null, status: "idle", rows: [] });
      setConsentError("");
      setC2Ask(null);
      setWithdrawAsk(null);
    }
  }, [authUser]);

  // A failed read is retried when the app comes back online or to the front.
  useEffect(() => {
    if (!authUser || consent.status !== "unknown" || consent.uid !== authUser.id) return undefined;
    const uid = authUser.id;
    const retry = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      checkConsents(uid);
    };
    window.addEventListener("online", retry);
    document.addEventListener("visibilitychange", retry);
    return () => {
      window.removeEventListener("online", retry);
      document.removeEventListener("visibilitychange", retry);
    };
  }, [authUser, consent.status, consent.uid, checkConsents]);

  // Sharing state follows the session. Signed out, there is nothing to ask
  // about; signed in, this is read once rather than watched, because the only
  // thing that changes it is the toggle below.
  useEffect(() => {
    let dead = false;
    if (!authUser) {
      setSharing({ linked: false, enabled: null });
      return;
    }
    (async () => {
      const state = await getCoachSharing();
      if (!dead) setSharing(state);
    })();
    return () => { dead = true; };
  }, [authUser]);

  // Wearables follow the session too. On every open this reads what is already
  // stored, then asks the server to fetch anything new and re-reads — so the
  // panel appears immediately from stored rows rather than waiting on Oura.
  // A failure anywhere in here leaves the app exactly as it was: this is an
  // addition to the log, never a precondition for using it.
  const [wearables, setWearables] = useState({ connections: [], days: [], workouts: [] });
  const [wearBusy, setWearBusy] = useState(null);
  const [wearMsg, setWearMsg] = useState("");
  const wearSyncedRef = useRef(null);
  const lastWearSyncRef = useRef(0);
  // Which user's first wearable read has finished (either way). The consent
  // screen waits for it, so it knows whether to offer C2.
  const [wearLoadedFor, setWearLoadedFor] = useState(null);

  useEffect(() => {
    let dead = false;
    if (!authUser) {
      setWearables({ connections: [], days: [], workouts: [] });
      wearSyncedRef.current = null;
      setWearLoadedFor(null);
      return;
    }
    (async () => {
      // Named, always. The coach's session passes the RLS policy's coach branch,
      // so an unfiltered read here hands him his clients' rows as if they were
      // his own. See loadWearables.
      const first = await loadWearables(authUser.id);
      if (dead) return;
      setWearLoadedFor(authUser.id);
      if (!first.ok) return;
      setWearables(first);

      // Reading what is stored needs no consent; asking Oura or Polar for more
      // writes it to the cloud, so that waits for C1 and C2 (Step 10 Phase 3).
      // This effect re-runs when wearAllowed turns true.
      if (!wearAllowed) return;
      // Once per signed-in session, not on every re-render.
      if (wearSyncedRef.current === authUser.id) return;
      wearSyncedRef.current = authUser.id;
      lastWearSyncRef.current = Date.now();
      const connected = first.connections.filter((c) => c.status !== "revoked");
      if (!connected.length) return;
      await Promise.all(connected.map((c) => syncVendor(c.vendor, 14)));
      if (dead) return;
      const after = await loadWearables(authUser.id);
      if (!dead && after.ok) setWearables(after);
    })();
    return () => { dead = true; };
  }, [authUser, wearAllowed]);

  // Coming back to the app (a tab left open, a PWA resumed) re-syncs when the
  // last sync is more than 10 minutes old, so a session finished since launch
  // appears without a restart. Failure leaves everything as it was.
  useEffect(() => {
    if (!authUser || !wearAllowed) return undefined;
    let dead = false;
    const onVisible = async () => {
      if (document.visibilityState !== "visible") return;
      if (!wearSyncedRef.current || Date.now() - lastWearSyncRef.current < 10 * 60 * 1000) return;
      lastWearSyncRef.current = Date.now();
      try {
        const cur = await loadWearables(authUser.id);
        if (dead || !cur.ok) return;
        const connected = cur.connections.filter((c) => c.status !== "revoked");
        if (!connected.length) return;
        await Promise.all(connected.map((c) => syncVendor(c.vendor, 14)));
        if (dead) return;
        const after = await loadWearables(authUser.id);
        if (!dead && after.ok) setWearables(after);
      } catch (e) { /* the log never depends on a sync */ }
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => { dead = true; document.removeEventListener("visibilitychange", onVisible); };
  }, [authUser, wearAllowed]);

  const recovery = useMemo(
    () => buildRecovery(wearables.days, wearables.workouts, authUser?.id || null),
    [wearables.days, wearables.workouts, authUser]
  );
  // Garmin's own sync line, read each time Settings opens. Null for everyone
  // but the one person whose data the server fetches from Garmin.
  const [garminState, setGarminState] = useState(null);
  useEffect(() => {
    if (!authUser) { setGarminState(null); return undefined; }
    if (!settingsOpen) return undefined;
    let dead = false;
    loadGarminStatus(authUser.id).then((g) => { if (!dead) setGarminState(g); });
    return () => { dead = true; };
  }, [authUser, settingsOpen]);
  const garminLine = garminLabel(garminState, wearAllowed);
  // What Garmin measured, for Progress and for the zones on a cardio day. `on` is
  // true only for the person whose data the server fetches. The zones are kept on
  // the device too: a session in a basement still needs its heart rate limits.
  // Runs again when the consent changes, so a withdrawal empties both.
  const [garmin, setGarmin] = useState(NO_GARMIN);
  useEffect(() => {
    setGarmin(NO_GARMIN);
    if (!authUser) return undefined;
    let dead = false;
    let last = 0;
    const uid = authUser.id;
    const load = async () => {
      last = Date.now();
      const g = await loadGarminData(uid);
      if (dead || !g) return; // no connection: keep what is shown
      setGarmin(g);
      store.saveJSON("garminZones", { uid, zones: g.zones });
    };
    (async () => {
      const kept = await store.loadJSON("garminZones", null);
      if (!dead && kept && kept.uid === uid && Array.isArray(kept.zones)) setGarmin((g) => (g.on ? g : { ...g, zones: kept.zones }));
      if (!dead) await load();
    })();
    const onVisible = () => {
      if (document.visibilityState === "visible" && Date.now() - last > 10 * 60 * 1000) load();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => { dead = true; document.removeEventListener("visibilitychange", onVisible); };
  }, [authUser, wearAllowed]);
  const watchZonesFor = useCallback((d) => zonesOn(garmin.zones, dateKey(d)), [garmin.zones]);
  // Meals from MyFitnessPal, sent to the server by the client's own phone. Empty
  // for everyone else. Read on open and when the app comes back to the front, so
  // the day's numbers grow as meals are logged. Separate from the rest: a failed
  // read keeps what is shown.
  const [food, setFood] = useState(NO_FOOD);
  useEffect(() => {
    setFood(NO_FOOD);
    if (!authUser) return undefined;
    let dead = false;
    let last = 0;
    const load = async () => {
      last = Date.now();
      const rows = await loadFood(authUser.id);
      if (!dead && rows) setFood(rows);
    };
    load();
    const onVisible = () => {
      if (document.visibilityState === "visible" && Date.now() - last > 10 * 60 * 1000) load();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => { dead = true; document.removeEventListener("visibilitychange", onVisible); };
  }, [authUser, wearAllowed]);
  const foodDays = useMemo(() => foodByDay(food, authUser?.id), [food, authUser]);
  const foodLine = foodLabel(food);
  // Weekly reviews, written on the server for one person. Empty for everyone else.
  // Kept in memory only. Follows the user's id, not the user object: signing in is
  // announced again each time the app comes to the front, and that must not empty
  // the card while there is no connection.
  const reviewUser = authUser?.id || null;
  const [reviewRows, setReviewRows] = useState(NO_REVIEWS);
  const reviewsCleared = useRef(0);
  useEffect(() => {
    setReviewRows(NO_REVIEWS);
    if (!reviewUser) return undefined;
    let dead = false;
    let last = 0;
    const load = async () => {
      last = Date.now();
      const before = reviewsCleared.current;
      const rows = await loadReviews(reviewUser);
      // Done was saved while this read was out: its rows may be from before that.
      if (!dead && rows && before === reviewsCleared.current) setReviewRows(rows);
    };
    load();
    const onVisible = () => {
      if (document.visibilityState === "visible" && Date.now() - last > 10 * 60 * 1000) load();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => { dead = true; document.removeEventListener("visibilitychange", onVisible); };
  }, [reviewUser]);
  const reviews = useMemo(() => readReviews(reviewRows, reviewUser), [reviewRows, reviewUser]);
  const weekReview = cardReview(reviews, todayKey);
  const earlierReviews = pastReviews(reviews, todayKey);
  // Like every other write to the cloud, this waits for a current C1.
  const finishReview = async (week) => {
    if (!c1Current || !(await clearReview(reviewUser, week))) return false;
    reviewsCleared.current += 1;
    const at = new Date().toISOString();
    setReviewRows((rows) => rows.map((r) => (
      r && r.user_id === reviewUser && r.week_start === week ? { ...r, cleared_at: at } : r)));
    return true;
  };
  const connByVendor = useMemo(() => {
    const out = {};
    (wearables.connections || []).forEach((c) => (out[c.vendor] = c));
    return out;
  }, [wearables.connections]);
  const [copyStatus, setCopyStatus] = useState("");
  const [importStatus, setImportStatus] = useState("");
  const [selectedExerciseId, setSelectedExerciseId] = useState(null);
  const [swapOpen, setSwapOpen] = useState(null);
  const [swapFree, setSwapFree] = useState({});
  // "Do it anyway" on an exercise that is on a break: opens its set boxes on
  // that day. Nothing is stored; logging the exercise is what counts.
  const [breakAnyway, setBreakAnyway] = useState({});

  /* ------------------------------ Load state ----------------------------- */

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const [l, ov, s] = await Promise.all([
        store.loadJSON("log", {}),
        store.loadJSON("overrides", {}),
        store.loadJSON("settings", { gentler: false, hrMax: null }),
      ]);
      if (cancelled) return;
      setLog(l);
      setOverrides(ov);
      setSettings(s);
      setHrMaxDraft(s.hrMax != null ? String(s.hrMax) : "");
      setLoading(false);
    })();
    return () => { cancelled = true; };
  }, []);

  /* ------------------------------- Cloud sync ----------------------------- */
  // Runs after the local load above. Signed out, this does nothing at all.
  //
  // Note it re-reads from `store` rather than from React state: state inside
  // this effect would be frozen at mount, and the store is always current.
  useEffect(() => {
    if (!isConfigured()) return;

    const attach = async (user) => {
      setAuthUser(user || null);
      const uid = user?.id || null;
      if (syncedUserRef.current === uid) return;   // same user, nothing to redo
      syncedUserRef.current = uid;
      setCloudMerged(false);                       // a new user has not merged yet

      await configureSync({ store, userId: uid, onStateChange: setSyncState });
      if (!uid) return;

      const [l, ov, s] = await Promise.all([
        store.loadJSON("log", {}),
        store.loadJSON("overrides", {}),
        store.loadJSON("settings", { gentler: false, hrMax: null }),
      ]);

      // Returns null if offline or the fetch failed — in which case the local
      // copy is left exactly as it is. Never a reason to lose anything.
      const merged = await pullAndMerge({ log: l, overrides: ov, settings: s });
      if (merged) {
        setLog(merged.log);
        setOverrides(merged.overrides);
        setSettings(merged.settings);
        setHrMaxDraft(merged.settings?.hrMax != null ? String(merged.settings.hrMax) : "");
        store.saveJSON("log", merged.log);
        store.saveJSON("overrides", merged.overrides);
        store.saveJSON("settings", merged.settings);
        // Still the same user? A sign-out or switch during the pull must not
        // open the gate for whoever is signed in now.
        if (syncedUserRef.current === uid) setCloudMerged(true);
      }

      // Consents, after the merge, whether or not the pull worked. configureSync
      // above closed the upload gate; only a current C1 opens it again. A failed
      // read keeps it closed and shows no screen (retried later).
      await checkConsents(uid);
    };

    // Programme delivery. Runs after the log merge because it is the less urgent
    // of the two and must never delay the day the client came here to log.
    // Failure is silent by design: the programme already on screen came from
    // cache or from the compiled file and is a valid one either way.
    const refresh = async (user) => {
      const uid = user?.id || null;
      if (!uid) return;
      const r = await refreshPrograms({
        prefix: STORAGE_PREFIX,
        compiled: COMPILED_PROGRAM,
        userId: uid,
        clientName: CLIENT_NAME,
        activeRowId: PROGRAM_SOURCE.rowId,
      });
      setProgramUpdate(
        r && r.ok && r.changed ? { rowId: r.rowId, name: r.name || null } : null
      );
    };

    let stopAuth = () => {};
    const stopConn = watchConnectivity();
    const attachThenRefresh = async (user) => { await attach(user); await refresh(user); };
    stopAuth = onAuthChange(attachThenRefresh);
    currentUser().then(attachThenRefresh);

    return () => { stopAuth(); stopConn(); };
  }, []);

  const viewedDate = useMemo(() => {
    const d = new Date(today);
    d.setDate(d.getDate() + dayOffset);
    return d;
  }, [today, dayOffset]);
  const viewedKey = dateKey(viewedDate);
  const rec = log[viewedKey];
  const ramp = isRampWeek(viewedDate);
  // Precedence: the weekly D toggle (an override) beats the day's stored
  // flag, which beats the app-wide setting. The 4th-week wave only SUGGESTS.
  const dayOverrideDeload = overrides[viewedKey]?.deload;
  // Precedence, after the app-wide toggle was removed: the week-scoped
  // Calendar toggle (an override) beats the day's stored flag, and there is
  // no third level any more. The old settings.gentler is deliberately not
  // read — two controls that shared behaviour but not display state could
  // each show "off" while the day was actually gentle.
  const gentler =
    typeof dayOverrideDeload === "boolean" ? dayOverrideDeload
    : typeof rec?.gentler === "boolean" ? rec.gentler
    : false;

  /* ------------------------ Reset drafts on day change -------------------- */

  const didInit = useRef(false);
  useEffect(() => {
    if (!didInit.current) { didInit.current = true; return; }
    const r = log[viewedKey];
    setNotesDraft(null);
    const drafts = {};
    Object.entries(r?.loads || {}).forEach(([exId, arr]) => {
      (arr || []).forEach((entry, i) => {
        if (entry?.w != null) drafts[`${exId}:${i}:w`] = String(entry.w);
        if (entry?.r != null) drafts[`${exId}:${i}:r`] = String(entry.r);
      });
    });
    setLoadDrafts(drafts);
    setExNoteDrafts({});
    setEditingNote(null);
  }, [viewedKey]); // eslint-disable-line react-hooks/exhaustive-deps

  /* ------------------- Save what is typed before backgrounding ----------- */
  // Every input saves on blur. Switching app or locking the phone does not
  // blur the focused box, and a browser that then discards the page (Samsung
  // Internet appears to do this between sets) loses the number that was typed
  // but not yet saved. Blurring the focused element when the page is hidden
  // runs that input's own onBlur, so it saves exactly as tapping out would.
  // Both events: visibilitychange fires on app switch and screen lock,
  // pagehide on close and reload.
  //
  // flushSync is what makes this work. The write to storage happens inside a
  // React state update, and React normally runs that a moment later. On a
  // reload or a discarded page there is no "later", so without flushSync the
  // blur fired and nothing was written (found 11 Nov 2026).
  useEffect(() => {
    const saveFocused = () => {
      const el = document.activeElement;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA")) {
        try { flushSync(() => el.blur()); } catch (e) { el.blur(); }
      }
    };
    const onHidden = () => { if (document.visibilityState === "hidden") saveFocused(); };
    document.addEventListener("visibilitychange", onHidden);
    window.addEventListener("pagehide", saveFocused);
    return () => {
      document.removeEventListener("visibilitychange", onHidden);
      window.removeEventListener("pagehide", saveFocused);
    };
  }, []);

  /* -------------------------------- Writers ------------------------------- */

  const persist = useCallback((updater) => {
    setLog((prev) => {
      const base = prev[viewedKey] || { done: {} };
      const nextRec = updater({ ...base });
      // An updater returns null for "nothing changed": no write, no upload.
      if (nextRec === null) return prev;
      const next = { ...prev, [viewedKey]: { ...nextRec, gentler } };
      store.saveJSON("log", next);
      queueLogDay(viewedKey, next[viewedKey]);
      return next;
    });
  }, [viewedKey, gentler]);

  // `now` is the tick as the client sees it. A session task can show ticked
  // from a logged duration without any done[] entry, so the flip is taken from
  // what is shown, not from the stored flag.
  const toggleTask = useCallback((id, now) => {
    persist((r) => ({ ...r, done: { ...r.done, [id]: now === undefined ? !r.done?.[id] : !now } }));
  }, [persist]);

  const markSection = useCallback((ids, value) => {
    persist((r) => {
      const done = { ...r.done };
      ids.forEach((id) => { done[id] = value; });
      return { ...r, done };
    });
  }, [persist]);

  /**
   * A choice task stores the picked option, and optionally a paired count.
   * Picking the "zero" option (e.g. Alcohol -> None) writes 0 to the count in
   * the same tap: a dry day should cost one press, not a typed zero, or the
   * logging habit quietly dies.
   */
  const setChoice = useCallback((task, value) => {
    persist((r) => {
      const choices = { ...(r.choices || {}), [task.id]: value };
      const next = { ...r, choices };
      if (task.countId) {
        const numbers = { ...(r.numbers || {}) };
        if (task.zeroOption && value === task.zeroOption) numbers[task.countId] = 0;
        else if (numbers[task.countId] === 0) delete numbers[task.countId];
        next.numbers = numbers;
      }
      return next;
    });
  }, [persist]);

  const setScale = useCallback((id, value) => {
    persist((r) => ({ ...r, scales: { ...(r.scales || {}), [id]: value } }));
  }, [persist]);

  const commitNumber = useCallback((id, raw) => {
    persist((r) => {
      const numbers = { ...(r.numbers || {}) };
      const n = parseNumberInput(raw);
      if (n !== null) numbers[id] = n;
      else delete numbers[id];
      // A number the app filled in becomes the client's own once they change it.
      // Tapping in and out changes nothing, so the field keeps following the meals.
      const next = { ...r, numbers };
      return numbers[id] === r.numbers?.[id] ? next : withoutMark(next, id);
    });
  }, [persist]);

  // Writes only what was typed, and only if it differs from what is stored.
  // Before 11 Nov 2026 the box started empty after a reload even when a note
  // was stored, and tapping in and out of it then saved "empty" over the note.
  // Now an untouched box (draft null) can never write, and the box shows the
  // stored note, so clearing a note takes actually deleting its text.
  const commitNotes = useCallback(() => {
    if (notesDraft === null) return;
    const t = notesDraft.trim();
    persist((r) => {
      if ((r.notes || "") === t) return null;
      const next = { ...r };
      if (t) next.notes = t; else delete next.notes;
      return next;
    });
  }, [persist, notesDraft]);

  // A long note is typed over minutes, and blur is the only other save. Save a
  // second after the last keystroke too, so a crash or a killed app costs at
  // most that second. The draft stays, so typing is not disturbed.
  useEffect(() => {
    if (notesDraft === null) return undefined;
    const t = setTimeout(commitNotes, 1000);
    return () => clearTimeout(t);
  }, [notesDraft, commitNotes]);

  // setCount: sets prescribed today (after ramp). When given, the exercise is
  // auto-ticked at the moment its last set gets reps - the transition only, so
  // a manual un-tick is not undone by a later edit. Reps, not weight, decide
  // "logged": bodyweight sets are logged with reps and no weight. Swapped
  // exercises (key "id::slug") are skipped - the swap already counts as done.
  const commitLoad = useCallback((exId, idx, field, raw, setCount) => {
    persist((r) => {
      const loads = { ...(r.loads || {}) };
      const before = loads[exId] || [];
      const arr = [...before];
      const prev = arr[idx] || {};
      const num = parseFloat(String(raw).trim().replace(",", "."));
      const val = raw !== "" && !isNaN(num) ? num : null;
      arr[idx] = { w: field === "w" ? val : prev.w ?? null, r: field === "r" ? val : prev.r ?? null };
      loads[exId] = arr;
      const next = { ...r, loads };
      if (setCount > 0 && !exId.includes("::")) {
        const complete = (a) => Array.from({ length: setCount }).every((_, i) => a[i]?.r != null);
        if (!complete(before) && complete(arr)) next.done = { ...r.done, [exId]: true };
      }
      return next;
    });
  }, [persist]);

  const commitExNote = useCallback((exId, raw) => {
    persist((r) => {
      const notes = { ...(r.exNotes || {}) };
      const t = (raw || "").trim();
      if ((notes[exId] || "") === t) return null;
      if (t) notes[exId] = t; else delete notes[exId];
      return { ...r, exNotes: notes };
    });
  }, [persist]);

  const toggleAlt = useCallback((exId, altName) => {
    persist((r) => {
      const subs = { ...(r.subs || {}) };
      if (subs[exId]) delete subs[exId];
      else subs[exId] = { name: altName };
      return { ...r, subs };
    });
  }, [persist]);

  // Swap to a named variant. Same {name, reason} shape the app has always
  // written, so existing substitution history stays readable.
  const setSwap = useCallback((exId, name, reason) => {
    persist((r) => {
      const subs = { ...(r.subs || {}) };
      const t = String(name || "").trim();
      if (t) subs[exId] = { name: t, reason: reason || null };
      else delete subs[exId];
      return { ...r, subs };
    });
  }, [persist]);

  const setSwapReason = useCallback((exId, reason) => {
    persist((r) => {
      const subs = { ...(r.subs || {}) };
      if (!subs[exId]) return r;
      subs[exId] = { ...subs[exId], reason: subs[exId].reason === reason ? null : reason };
      return { ...r, subs };
    });
  }, [persist]);

  const updateSettings = useCallback((partial) => {
    setSettings((prev) => {
      const next = { ...prev, ...partial };
      store.saveJSON("settings", next);
      queueSettings(next);
      return next;
    });
  }, []);

  const writeOverrides = useCallback((updater) => {
    setOverrides((prev) => {
      const next = updater(prev);
      store.saveJSON("overrides", next);
      queueOverrideChanges(prev, next);
      return next;
    });
  }, []);

  const setBlock = useCallback((d, slot, value) => {
    const key = dateKey(d);
    writeOverrides((prev) => ({ ...prev, [key]: { ...(prev[key] || {}), [slot]: value } }));
  }, [writeOverrides]);

  const resetBlock = useCallback((d, slot) => {
    const key = dateKey(d);
    writeOverrides((prev) => {
      if (!prev[key]) return prev;
      const day = { ...prev[key] };
      delete day[slot];
      const next = { ...prev };
      if (Object.keys(day).length === 0) delete next[key]; else next[key] = day;
      return next;
    });
  }, [writeOverrides]);

  const swapBlock = useCallback((a, b, slot) => {
    const ka = dateKey(a), kb = dateKey(b);
    // `?? null`, not a bare read. These are the only two places that index one
    // date's resolved slots with a slot name that came from ANOTHER date, so the
    // two versions can disagree about whether the slot exists at all and the
    // read can be undefined. Writing `{slot: undefined}` into overrides means
    // "cleared" in memory (hasOwnProperty is true) and "not set" after a reload
    // (JSON.stringify drops the key), so the day would silently change under the
    // client on their next open. null means cleared, both times.
    const ia = resolveSchedule(a, "auto", overrides, programForDate).slots[slot] ?? null;
    const ib = resolveSchedule(b, "auto", overrides, programForDate).slots[slot] ?? null;
    writeOverrides((prev) => ({
      ...prev,
      [ka]: { ...(prev[ka] || {}), [slot]: ib },
      [kb]: { ...(prev[kb] || {}), [slot]: ia },
    }));
  }, [overrides, writeOverrides]);

  /**
   * Sick / travel / injured. Stored in overrides so one flag clears the day
   * everywhere at once — Today, the Calendar, and every past-day figure that
   * buildHistoryRows recomputes. Nothing is deleted: unset it and the day
   * returns exactly as it was.
   */
  const setSkip = useCallback((d, reason) => {
    const key = dateKey(d);
    writeOverrides((prev) => {
      const day = { ...(prev[key] || {}) };
      if (reason) day.skip = reason;
      else delete day.skip;
      const next = { ...prev };
      if (Object.keys(day).length === 0) delete next[key];
      else next[key] = day;
      return next;
    });
  }, [writeOverrides]);

  /** The weekly deload toggle writes the flag to all 7 days of that week. */
  const setWeekDeload = useCallback((weekMonday, value) => {
    writeOverrides((prev) => {
      const next = { ...prev };
      for (let i = 0; i < 7; i++) {
        const d = new Date(weekMonday);
        d.setDate(d.getDate() + i);
        const key = dateKey(d);
        if (value) next[key] = { ...(next[key] || {}), deload: true };
        else {
          const day = { ...(next[key] || {}) };
          delete day.deload;
          if (Object.keys(day).length === 0) delete next[key];
          else next[key] = day;
        }
      }
      return next;
    });
  }, [writeOverrides]);

  const commitHrMax = useCallback(() => {
    const n = parseInt(hrMaxDraft.trim(), 10);
    updateSettings({ hrMax: hrMaxDraft.trim() !== "" && !isNaN(n) && n > 0 ? n : null });
  }, [hrMaxDraft, updateSettings]);

  // `draft`: { name, typeId, durationMin, distanceKm, hrAvg, hrMax }. Every entry
  // keeps `name` (Coach reads it); the numbers are written only when given.
  const addActivity = useCallback((d, draft) => {
    const t = String(draft.name || "").trim();
    if (!t) return;
    const entry = { id: `${Date.now()}`, name: t, typeId: draft.typeId || null, source: "manual" };
    for (const f of ["durationMin", "distanceKm", "hrAvg", "hrMax"]) {
      if (typeof draft[f] === "number") entry[f] = draft[f];
    }
    const key = dateKey(d);
    writeOverrides((prev) => {
      const day = { ...(prev[key] || {}) };
      const list = Array.isArray(day.activities) ? day.activities : [];
      day.activities = [...list, entry];
      return { ...prev, [key]: day };
    });
  }, [writeOverrides]);

  // A workout the client has dealt with is remembered as "<vendor>:<session id>"
  // in overrides[day].dismissedWorkouts, which matchDay() already reads. It
  // carries a dismissal AND a confirmed planned match (a planned match writes no
  // activities[] entry, so there is nothing else for matchDay to see).
  const dismissWorkout = useCallback((d, w) => {
    const key = dateKey(d);
    const id = `${w.vendor}:${w.vendor_session_id}`;
    writeOverrides((prev) => {
      const day = { ...(prev[key] || {}) };
      const list = Array.isArray(day.dismissedWorkouts) ? day.dismissedWorkouts : [];
      if (list.includes(id)) return prev;
      day.dismissedWorkouts = [...list, id];
      return { ...prev, [key]: day };
    });
  }, [writeOverrides]);

  // Strength / yoga OK on a planned day: the watch session is kept on the block
  // being filled in (duration, average and max HR), as an activities[] entry with
  // `slot` + `block`. It is not an extra, adds no tick, and counts no cardio.
  const recordSession = useCallback((d, w, slot, block, program) => {
    const key = dateKey(d);
    const id = `${w.vendor}:${w.vendor_session_id}`;
    writeOverrides((prev) => {
      const day = { ...(prev[key] || {}) };
      const list = Array.isArray(day.activities) ? day.activities : [];
      if (list.some((a) => a && a.workout && `${a.workout.vendor}:${a.workout.vendorSessionId}` === id)) return prev;
      day.activities = [...list, activityFromWorkout(w, program, { slot, block })];
      return { ...prev, [key]: day };
    });
  }, [writeOverrides]);

  const confirmExtraWorkout = useCallback((d, w, program) => {
    const key = dateKey(d);
    writeOverrides((prev) => {
      const day = { ...(prev[key] || {}) };
      const list = Array.isArray(day.activities) ? day.activities : [];
      day.activities = [...list, activityFromWorkout(w, program)];
      return { ...prev, [key]: day };
    });
  }, [writeOverrides]);

  // Every result field the block declares and the watch has (duration, distance,
  // average and max HR) goes to its task (never an activities[] entry, or the
  // weekly total would count the session twice), and the block's session task is
  // ticked once. A value the client already typed is theirs: it is kept, field
  // by field, and only the key is recorded.
  const confirmPlannedWorkout = useCallback((d, w, block) => {
    const key = dateKey(d);
    const { numbers: add, sessionTaskId } = resultWritesFromWorkout(block, w, null);
    setLog((prev) => {
      const base = prev[key] || { done: {} };
      const fresh = {};
      Object.entries(add).forEach(([id, v]) => { if (typeof base.numbers?.[id] !== "number") fresh[id] = v; });
      const tick = sessionTaskId && !base.done?.[sessionTaskId];
      if (!Object.keys(fresh).length && !tick) return prev;
      const rec = { ...base, numbers: { ...(base.numbers || {}), ...fresh } };
      if (tick) rec.done = { ...(base.done || {}), [sessionTaskId]: true };
      const next = { ...prev, [key]: rec };
      store.saveJSON("log", next);
      queueLogDay(key, next[key]);
      return next;
    });
    setLoadDrafts((p) => { const n = { ...p }; Object.keys(add).forEach((id) => delete n[`num:${id}`]); return n; });
    dismissWorkout(d, w);
  }, [dismissWorkout]);

  // Steps auto-tick (D11). Each day's step count is the signed-in user's OWN
  // Oura row for that day — never collapseDays, never another vendor (Polar
  // sends no day rows). No row, or steps null, is "unknown", never 0.
  const ouraSteps = useMemo(() => {
    const out = {};
    const uid = authUser?.id;
    if (!uid) return out;
    for (const r of wearables.days || []) {
      if (r && r.vendor === "oura" && r.user_id === uid && typeof r.steps === "number" && Number.isFinite(r.steps)) {
        out[r.day] = r.steps;
      }
    }
    return out;
  }, [wearables.days, authUser]);
  const hasOura = Boolean(connByVendor.oura && connByVendor.oura.status !== "revoked");

  // Today and the 6 days before: each day built with ITS OWN programme
  // (programForDate), so a day before the version that carries `auto` is never
  // touched. Writes like confirmPlannedWorkout. Only after this session's first
  // successful merge — see cloudMerged.
  useEffect(() => {
    if (!cloudMerged || !authUser) return;
    const ticks = {};
    for (let i = 0; i < 7; i++) {
      const d = new Date(today);
      d.setDate(d.getDate() - i);
      const key = dateKey(d);
      if (!(key in ouraSteps)) continue;
      const dayRec = log[key] || null;
      const secs = buildSections(
        d,
        { weekType: "auto", gentler: Boolean(dayRec?.gentler), overrides, hrMax: settings.hrMax, record: dayRec },
        programForDate
      );
      const ids = stepsAutoTicks(secs, dayRec, ouraSteps[key]);
      if (ids.length) ticks[key] = ids;
    }
    if (!Object.keys(ticks).length) return;
    setLog((prev) => {
      let next = prev;
      for (const [key, ids] of Object.entries(ticks)) {
        const base = next[key] || { done: {} };
        // Re-checked against the latest state: a tap since the render wins.
        const fresh = ids.filter((id) => base.done?.[id] === undefined);
        if (!fresh.length) continue;
        const done = { ...(base.done || {}) };
        fresh.forEach((id) => { done[id] = true; });
        next = { ...next, [key]: { ...base, done } };
        queueLogDay(key, next[key]);
      }
      if (next !== prev) store.saveJSON("log", next);
      return next;
    });
  }, [cloudMerged, authUser, ouraSteps, log, overrides, settings.hrMax, today]);

  // Food: the same days and the same merge gate as the steps above. Writes only
  // into an empty field or over a number it wrote itself (core/food.js), and only
  // where that day's own programme has the field.
  useEffect(() => {
    if (!cloudMerged || !authUser) return;
    const fills = {};
    for (let i = 0; i < 7; i++) {
      const d = new Date(today);
      d.setDate(d.getDate() - i);
      const key = dateKey(d);
      const dayRec = log[key] || null;
      const wanted = foodFills(dayRec, foodDays[key]);
      if (!Object.keys(wanted).length) continue;
      const fields = new Set(buildSections(
        d,
        { weekType: "auto", gentler: Boolean(dayRec?.gentler), overrides, hrMax: settings.hrMax, record: dayRec },
        programForDate
      ).flatMap((s) => s.tasks).filter((t) => t.type === "number").map((t) => t.id));
      if (Object.keys(wanted).some((id) => fields.has(id))) fills[key] = fields;
    }
    if (!Object.keys(fills).length) return;
    setLog((prev) => {
      let next = prev;
      for (const [key, fields] of Object.entries(fills)) {
        // Worked out again on the latest state: a number typed since the render wins.
        const fresh = Object.fromEntries(Object.entries(foodFills(next[key], foodDays[key])).filter(([id]) => fields.has(id)));
        if (!Object.keys(fresh).length) continue;
        next = { ...next, [key]: withFills(next[key], fresh) };
        queueLogDay(key, next[key]);
      }
      if (next !== prev) store.saveJSON("log", next);
      return next;
    });
  }, [cloudMerged, authUser, foodDays, log, overrides, settings.hrMax, today]);

  const removeActivity = useCallback((d, id) => {
    const key = dateKey(d);
    writeOverrides((prev) => removeActivityOverride(prev, key, id));
  }, [writeOverrides]);

  /* -------------------------------- Derived ------------------------------- */

  // The break rule, worked out from the logged scores on every change. Nothing
  // about it is stored, so correcting a score corrects everything.
  const breakOn = useCallback((d) => {
    const key = dateKey(d);
    return shownBreak(breakStatesFor([key], log, programForDate)[key], key, todayKey);
  }, [log, todayKey]);
  const dayBreak = useMemo(() => breakOn(viewedDate), [breakOn, viewedDate]);

  const sections = useMemo(
    () => buildSections(
      viewedDate,
      { weekType: "auto", gentler, overrides, hrMax: settings.hrMax, watchZones: watchZonesFor(viewedDate), record: rec, breakPhase: dayBreak.phase },
      programForDate
    ),
    [viewedDate, gentler, overrides, settings.hrMax, watchZonesFor, rec, dayBreak.phase]
  );
  const info = useMemo(
    () => resolveSchedule(viewedDate, "auto", overrides, programForDate),
    [viewedDate, overrides]
  );

  const countable = useMemo(() => countableTasks(sections), [sections]);

  // Wearable matches for the viewed day, and the weekly cardio line. Signed out
  // there are no workouts, so both are empty and nothing renders.
  const viewedProgram = programForDate(viewedDate);
  const dayMatches = useMemo(
    () => splitMatches(viewedDate, info, wearables.workouts, viewedProgram, overrides),
    [viewedDate, info, wearables.workouts, viewedProgram, overrides]
  );
  const cardioWeek = useMemo(() => {
    const hasTarget = (pr) => pr.slots.some((sl) => !NON_CARDIO_SLOTS.includes(sl) &&
      Object.values(blocksFor(pr, sl)).some((b) => b && b.cardio && b.cardio.durationTaskId));
    const monday = new Date(viewedDate);
    monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
    let any = false;
    for (let i = 0; i < 7 && !any; i++) {
      const d = new Date(monday);
      d.setDate(d.getDate() + i);
      any = hasTarget(programForDate(d));
    }
    return any ? Math.round(weeklyCardioMinutes(monday, log, overrides, programForDate)) : null;
  }, [viewedDate, log, overrides]);

  // Train tab. The same section objects Today renders, filtered - no second
  // definition of a session, so the ring and history cannot disagree with it.
  const trainSections = useMemo(() => sections.filter((s) => s.cat === "strength"), [sections]);
  const trainTasks = useMemo(() => countableTasks(trainSections), [trainSections]);
  const trainDone = trainTasks.filter((t) => isTaskDone(t, rec)).length;
  // Nothing to lift today: find the next scheduled strength session, same
  // resolution rule buildSections uses (slot value -> block -> cat).
  const nextStrength = useMemo(() => {
    if (trainSections.length) return null;
    for (let i = 1; i <= 42; i++) {
      const d = new Date(viewedDate);
      d.setDate(d.getDate() + i);
      const pd = programForDate(d);
      const s = resolveSchedule(d, "auto", overrides, pd);
      for (const slot of pd.slots) {
        const v = s.slots[slot];
        const block = v && blocksFor(pd, slot)[v];
        if (block && (block.cat || slot) === "strength") return { date: d, label: block.label };
      }
    }
    return null;
  }, [trainSections, viewedDate, overrides]);
  const doneCount = countable.filter((t) => isTaskDone(t, rec)).length;
  const pct = countable.length ? doneCount / countable.length : 0;

  const historyRows = useMemo(() => buildHistoryRows(log, overrides, programForDate), [log, overrides]);
  const trendRows = useMemo(() => historyRows.filter((r) => r.date !== todayKey), [historyRows, todayKey]);
  const streak = useMemo(() => computeStreak(historyRows), [historyRows]);
  const heatmap = useMemo(() => buildHeatmapCells(historyRows, 12), [historyRows]);
  const completionSeries = useMemo(
    () => trendRows.slice(-30).map((r) => ({
      label: r.dateObj.toLocaleDateString(undefined, { day: "numeric", month: "short" }),
      pct: Math.round(r.pct * 100),
    })),
    [trendRows]
  );
  const avgPct = trendRows.length
    ? trendRows.slice(-30).reduce((s, r) => s + r.pct, 0) / Math.min(trendRows.length, 30)
    : 0;

  const exercisesWithHistory = useMemo(() => {
    const found = new Set();
    Object.values(log).forEach((r) => {
      Object.entries(r?.loads || {}).forEach(([id, arr]) => {
        // Reps alone count too: a bodyweight set may have an empty kg box.
        if ((arr || []).some((e) => e?.w != null || e?.r != null)) found.add(id);
      });
    });
    // One entry per movement: the same lift logged under several slot ids or
    // swaps is merged into a single line (display only, no data moves).
    return groupLoadKeysByName([...found], strengthNameFor);
  }, [log]);

  useEffect(() => {
    if (exercisesWithHistory.length && !exercisesWithHistory.some((e) => e.id === selectedExerciseId)) {
      setSelectedExerciseId(exercisesWithHistory[0].id);
    }
  }, [exercisesWithHistory, selectedExerciseId]);

  // Kilos for a loaded lift, total reps for a bodyweight one (movements.js).
  const strengthChart = useMemo(() => {
    const sel = exercisesWithHistory.find((e) => e.id === selectedExerciseId);
    if (!sel) return { mode: "kg", data: [], latest: null };
    const c = strengthSeries(log, sel.keys, todayKey);
    return { ...c, data: c.data.slice(-30) };
  }, [log, exercisesWithHistory, selectedExerciseId, todayKey]);

  /**
   * Every chart in Progress, built from PROGRAM.tracking. Purely declarative:
   * a client tracks something by listing it in their program file, and the
   * chart appears. Nothing here knows what a "bodyweight" or a "unit" is.
   *
   * Three kinds:
   *   scales  1-5 ratings   -> value + rolling average, fixed axis
   *   numbers measurements  -> value + rolling average, auto axis
   *           ...unless rollingTotal is set, in which case the WEEKLY TOTAL is
   *           the meaningful figure (alcohol), not the daily average
   *   rates   yes/no habits -> rolling hit-rate as a percentage
   */
  // Garmin's three charts. All empty without Garmin rows, and then not shown.
  const garminCharts = useMemo(() => {
    const cfg = (PROGRAM.tracking?.numbers || []).find((n) => n && n.garmin === "vo2max") || null;
    return {
      vo2Id: cfg?.id || null,
      vo2Targets: Array.isArray(cfg?.targets) ? cfg.targets : [],
      vo2: vo2Points(garmin.vo2, log, cfg?.id),
      battery: batterySeries(garmin.days, recovery?.series, todayKey),
      zoneWeeks: weeklyZoneMinutes(garmin.workouts, todayKey),
      zones: zonesOn(garmin.zones, todayKey),
    };
  }, [garmin, log, recovery, todayKey]);

  const trackedCharts = useMemo(() => {
    const t = PROGRAM.tracking || {};
    const out = [];
    const recent = (arr) => arr.slice(-60);

    for (const spec of t.scales || []) {
      const cfg = typeof spec === "string" ? { id: spec, label: spec } : spec;
      const data = recent(computeSeries(trendRows, cfg.id, { bucket: "scales", windowDays: cfg.rolling || 7 }));
      if (data.length) {
        out.push({
          id: cfg.id, title: cfg.label, data, unit: "",
          color: (CATS[cfg.cat] && CATS[cfg.cat].color) || ACCENT_2,
          domain: [1, cfg.max || 5],
          note: `Grey dots are each day. The line is the ${cfg.rolling || 7}-day average — that is the one to read.`,
        });
      }
    }

    for (const cfg of t.numbers || []) {
      if (cfg.chart === false) continue;
      // Garmin measures this one and has its own card (below).
      if (cfg.id === garminCharts.vo2Id && garminCharts.vo2.length) continue;
      if (cfg.rollingTotal) {
        const data = recent(computeRollingTotal(trendRows, cfg.id, { windowDays: cfg.rollingTotal }));
        if (data.some((d) => d.value > 0)) {
          out.push({
            id: cfg.id, title: cfg.label, data, unit: cfg.unit ? ` ${cfg.unit}` : "",
            color: (CATS[cfg.cat] && CATS[cfg.cat].color) || ACCENT,
            kind: "total", totalWindow: cfg.rollingTotal,
            reference: cfg.reference, referenceLabel: cfg.referenceLabel,
            note: `Grey dots are each day. The line is the running ${cfg.rollingTotal}-day total — the figure worth watching.`,
          });
        }
        continue;
      }
      const data = recent(computeSeries(trendRows, cfg.id, { bucket: "numbers", windowDays: cfg.rolling || 7 }));
      if (data.length) {
        out.push({
          id: cfg.id, title: cfg.label, data, unit: cfg.unit ? ` ${cfg.unit}` : "",
          color: (CATS[cfg.cat] && CATS[cfg.cat].color) || ACCENT,
          domain: ["dataMin - 1", "dataMax + 1"],
          note: `Grey dots are each day. The line is the ${cfg.rolling || 7}-day average — that is the one to read.`,
        });
      }
    }

    for (const cfg of t.rates || []) {
      const data = recent(computeSeries(trendRows, cfg.id, { bucket: "done", windowDays: cfg.rolling || 7 }));
      if (data.length) {
        out.push({
          id: cfg.id, title: cfg.label, data, unit: "%", hideValue: true,
          color: (CATS[cfg.cat] && CATS[cfg.cat].color) || CATS.check.color,
          domain: [0, 100],
          note: `How often you hit this over a rolling ${cfg.rolling || 7} days — smooths out day-to-day noise.`,
        });
      }
    }

    return out;
  }, [trendRows, garminCharts]);

  const lastLoads = useMemo(() => {
    const out = {};
    Object.keys(log).sort().forEach((dstr) => {
      if (dstr >= viewedKey) return;
      Object.entries(log[dstr]?.loads || {}).forEach(([id, arr]) => {
        if ((arr || []).some((e) => e?.w != null || e?.r != null)) {
          const [y, m, d] = dstr.split("-").map(Number);
          out[id] = { dateObj: new Date(y, m - 1, d), entries: arr };
        }
      });
    });
    return out;
  }, [log, viewedKey]);

  // Same history, keyed by movement name instead of load key. The "Last: …"
  // line shows whichever is newer, this or the slot's own history: a barbell
  // bench press swapped in for dumbbell bench (Session C) must show the one done
  // in Session A last week, not the previous swap from six weeks ago — and the
  // other way round.
  const lastLoadsMovement = useMemo(
    () => lastLoadsByMovement(log, viewedKey, strengthNameFor),
    [log, viewedKey],
  );

  // Names offered while a swap is typed by hand, so a known lift is not saved
  // under a second spelling and does not start a second history.
  const swapNames = useMemo(() => knownMovements({
    log,
    programNames: Object.values(blocksFor(PROGRAM, "strength")).flatMap((b) => b.exercises.map((e) => e.name)),
    libraryNames: Object.values(PATTERNS).flat().map((v) => v.name),
    lastByMovement: lastLoadsMovement,
  }), [log, lastLoadsMovement]);

  // The most recent earlier note per exercise, with the day it was written.
  // Keyed by the exercise's own id, never by the swapped variant, so the note
  // follows the exercise whichever variant is selected (unlike loads, which
  // are per variant on purpose).
  const lastExNotes = useMemo(() => {
    const out = {};
    Object.keys(log).sort().forEach((dstr) => {
      if (dstr >= viewedKey) return;
      Object.entries(log[dstr]?.exNotes || {}).forEach(([id, note]) => {
        if (note) out[id] = { note, day: dstr };
      });
    });
    return out;
  }, [log, viewedKey]);

  // "12 Nov" - with the year only when it is not the viewed day's year.
  const noteDateLabel = (dstr) => {
    const [y, m, d] = dstr.split("-").map(Number);
    const opts = { day: "numeric", month: "short" };
    if (y !== viewedDate.getFullYear()) opts.year = "numeric";
    return new Date(y, m - 1, d).toLocaleDateString(undefined, opts);
  };

  /* -------------------------------- Backup -------------------------------- */

  const exportBackup = useCallback(() => {
    setBackupText(JSON.stringify({ log, overrides, settings, exportedAt: todayKey }));
    setImportStatus("");
  }, [log, overrides, settings, todayKey]);

  const copyBackup = useCallback(async () => {
    const text = backupText || JSON.stringify({ log, overrides, settings });
    if (!backupText) setBackupText(text);
    try {
      await navigator.clipboard.writeText(text);
      setCopyStatus("Copied");
    } catch {
      setCopyStatus("Select and copy");
    }
    setTimeout(() => setCopyStatus(""), 2500);
  }, [backupText, log, overrides, settings]);

  const importBackup = useCallback(() => {
    try {
      const parsed = JSON.parse(backupText);
      if (!parsed || typeof parsed !== "object") throw new Error("bad");
      setLog(parsed.log || {});
      setOverrides(parsed.overrides || {});
      setSettings(parsed.settings || { gentler: false, hrMax: null });
      store.saveJSON("log", parsed.log || {});
      store.saveJSON("overrides", parsed.overrides || {});
      store.saveJSON("settings", parsed.settings || { gentler: false, hrMax: null });
      // A restore is a deliberate act — push every day of it up.
      Object.keys(parsed.log || {}).forEach((d) => queueLogDay(d, parsed.log[d]));
      queueOverrideChanges({}, parsed.overrides || {});
      queueSettings(parsed.settings || { gentler: false, hrMax: null });
      setImportStatus("Restored");
    } catch {
      setImportStatus("Couldn't read that — check it's a full backup");
    }
    setTimeout(() => setImportStatus(""), 3500);
  }, [backupText]);

  /* --------------------------------- Render -------------------------------- */

  /* ------------------------------- Consents ------------------------------- */
  // Step 10 Phase 3. Plain functions, not hooks: they run on a tap.

  const hasWearable = (wearables.connections || []).some((c) => c.status !== "revoked");

  // Sign out on this device. Local data is never touched; the gate closes first
  // so nothing can go up in between.
  const signOutHere = async (msg) => {
    setUploadsAllowed(false);
    await signOut();
    syncedUserRef.current = null;
    setAuthMsg(msg);
  };

  // After a give or withdraw: read the rows back so the screen and Settings
  // show what the database holds. If that read fails, `fallback` (built from
  // what the calls returned) stands in, so a good answer is never lost to a
  // bad connection a second later.
  const settleConsents = async (uid, fallback) => {
    const again = await fetchConsents();
    if (syncedUserRef.current !== uid) return null;
    const rows = again.ok ? again.data.filter((r) => r && r.user_id === uid) : fallback;
    setConsent({ uid, status: "loaded", rows });
    const st = consentState(rows);
    setUploadsAllowed(st.C1 === "current");
    if (st.C1 === "current") flushNow();
    return st;
  };

  // Rows as they stand after `given` rows were recorded and `ended` codes ended.
  // give_consent returns the existing row when the same text was already given,
  // so a returned row replaces its old copy rather than ending it.
  const rowsAfter = (rows, given, ended) => {
    const now = new Date().toISOString();
    const g = given.filter(Boolean);
    const out = (rows || [])
      .filter((r) => !g.some((x) => x.id === r.id))
      .map((r) => {
        if (r.ended_at != null) return r;
        if (ended.includes(r.code)) return { ...r, ended_at: now, end_reason: "withdrawn" };
        if (g.some((x) => x.code === r.code)) return { ...r, ended_at: now, end_reason: "superseded" };
        return r;
      });
    return [...out, ...g];
  };

  const reloadWearables = async () => {
    const after = await loadWearables(authUser?.id);
    if (after.ok) setWearables(after);
  };

  // The consent screen's Continue. `c2` = the C2 box was ticked; `dropWearables`
  // = it was shown, not ticked, and the person confirmed disconnecting.
  const acceptConsents = async ({ c2, dropWearables }) => {
    const uid = authUser?.id;
    if (!uid || consentBusy) return;
    setConsentBusy(true);
    setConsentError("");
    const given = [];
    const fail = (e) => { setConsentBusy(false); setConsentError(e || "Could not save. Check your connection and try again."); };
    const r1 = await giveConsent("C1", consentLang);
    if (!r1.ok) return fail(r1.error);
    given.push(r1.data);
    if (c2) {
      const r2 = await giveConsent("C2", consentLang);
      if (!r2.ok) return fail(r2.error);
      given.push(r2.data);
    }
    if (dropWearables) {
      const rw = await withdrawConsent("C2");
      if (!rw.ok) return fail(rw.error);
      await reloadWearables();
    }
    await settleConsents(uid, rowsAfter(consent.rows, given, dropWearables ? ["C2"] : []));
    setConsentBusy(false);
  };

  // Connect (Oura or Polar) needs a current C2. Without it, the C2 text is shown
  // first; this runs once it has been given.
  const startConnect = async (vendor) => {
    setWearBusy(vendor);
    setWearMsg("Opening…");
    const r = await connectUrl(vendor);
    setWearBusy(null);
    if (r.ok && r.url) window.location.href = r.url;
    else setWearMsg(r.error || "Could not start.");
  };

  const giveC2ThenConnect = async (vendor) => {
    const uid = authUser?.id;
    if (!uid || consentBusy) return;
    setConsentBusy(true);
    setConsentError("");
    const r = await giveConsent("C2", consentLang);
    if (!r.ok) {
      setConsentBusy(false);
      setConsentError(r.error || "Could not save. Check your connection and try again.");
      return;
    }
    await settleConsents(uid, rowsAfter(consent.rows, [r.data], []));
    setConsentBusy(false);
    setC2Ask(null);
    await startConnect(vendor);
  };

  // Settings → Privacy and consents → Withdraw, after its confirm.
  const confirmWithdraw = async (code) => {
    const uid = authUser?.id;
    if (!uid || consentBusy) return;
    setConsentBusy(true);
    setConsentError("");
    if (code === "C1") setUploadsAllowed(false); // ending coaching: nothing more goes up
    const r = await withdrawConsent(code);
    if (!r.ok) {
      setConsentBusy(false);
      setConsentError(r.error || "Could not withdraw. Check your connection and try again.");
      if (code === "C1") setUploadsAllowed(c1Current); // nothing changed: back as it was
      return;
    }
    setWithdrawAsk(null);
    if (code === "C2") {
      await reloadWearables();
      await settleConsents(uid, rowsAfter(consent.rows, [], ["C2"]));
      setConsentBusy(false);
      setWearMsg("");
      return;
    }
    setConsentBusy(false);
    await signOutHere(CONSENT_UI[consentLang].withdrawnC1);
  };

  const consentScreenOpen =
    consentLoaded && !c1Current && wearLoadedFor === authUser.id;

  if (loading) {
    return (
      <div style={{ background: BG }} className="min-h-screen flex items-center justify-center">
        <FontImport />
        <p style={{ color: TEXT_SECONDARY, fontFamily: FONT_BODY }} className="text-sm">Loading…</p>
      </div>
    );
  }

  const dateLabel = viewedDate.toLocaleDateString(undefined, {
    weekday: "long", day: "numeric", month: "long",
  });
  const reviewSection = earlierReviews.length > 0 && (
    <Section title="Weekly reviews" color={ACCENT}
             subtitle={`${earlierReviews.length} review${earlierReviews.length === 1 ? "" : "s"}`}>
      {earlierReviews.map((r) => <PastReview key={r.week} review={r} theme={activeTheme} />)}
    </Section>
  );
  const size = 88, stroke = 8;
  const radius = (size - stroke) / 2;
  const circ = 2 * Math.PI * radius;

  return (
    <div style={{ background: BG, fontFamily: FONT_BODY, color: TEXT_PRIMARY }} className="min-h-screen w-full pb-12">
      <FontImport />

      {consentScreenOpen && (
        <ConsentScreen key={consent.uid} theme={activeTheme} lang={consentLang} onLang={setConsentLang}
                       outdated={consentStates.C1 === "outdated"} showC2={hasWearable}
                       busy={consentBusy} error={consentError}
                       onAccept={acceptConsents}
                       onDecline={() => signOutHere(CONSENT_UI[consentLang].declined)} />
      )}
      {c2Ask && authUser && !consentScreenOpen && (
        <C2Prompt key={c2Ask} theme={activeTheme} vendor={c2Ask} lang={consentLang} onLang={setConsentLang}
                  busy={consentBusy} error={consentError}
                  onBack={() => { setC2Ask(null); setConsentError(""); }}
                  onGive={() => giveC2ThenConnect(c2Ask)} />
      )}

      <div className="px-4 pt-6 pb-4 max-w-md mx-auto">
        <div className="flex items-start justify-between">
          <div className="flex-1 min-w-0">
            <p style={{ fontFamily: FONT_BODY, color: ACCENT, letterSpacing: "0.16em" }}
               className="text-[10px] uppercase font-semibold">
              {CLIENT_LABEL}
            </p>
            {view === "today" || view === "train" ? (
              <div className="flex items-center gap-1 mt-1 -ml-1.5">
                <button onClick={() => setDayOffset((o) => o - 1)} aria-label="Previous day"
                        style={{ color: TEXT_MUTED }} className="shrink-0 p-1.5 rounded-lg">
                  <ChevronLeft size={18} />
                </button>
                <h1 style={{ fontFamily: FONT_DISPLAY }} className="text-[17px] font-semibold truncate flex-1 text-center">
                  {dateLabel}
                </h1>
                <button onClick={() => setDayOffset((o) => o + 1)} aria-label="Next day"
                        style={{ color: TEXT_MUTED }} className="shrink-0 p-1.5 rounded-lg">
                  <ChevronRight size={18} />
                </button>
              </div>
            ) : (
              <h1 style={{ fontFamily: FONT_DISPLAY }} className="text-lg font-semibold mt-1">
                {view === "calendar" ? "Calendar" : view === "history" ? "Progress" : "Your Program"}
              </h1>
            )}
          </div>
          <button onClick={() => setSettingsOpen((v) => !v)} aria-label="Settings"
                  style={{ borderColor: BORDER, color: settingsOpen ? ACCENT : TEXT_MUTED, background: CARD }}
                  className="mt-1 ml-2 shrink-0 rounded-full border p-2">
            <Settings2 size={16} />
          </button>
        </div>

        <div className="flex gap-1 p-1 rounded-xl border mt-3" style={{ borderColor: BORDER, background: CARD }}>
          {[["today", "Today"], ["train", "Train"], ["calendar", "Calendar"], ["history", "Progress"], ["program", "Program"]].map(([k, label]) => (
            <button key={k} onClick={() => setView(k)}
                    style={{ background: view === k ? ACCENT : "transparent", color: view === k ? ON_ACCENT : TEXT_SECONDARY }}
                    className="flex-1 text-[11px] font-semibold py-1.5 rounded-lg">
              {label}
            </button>
          ))}
        </div>

        {settingsOpen && (
          <div style={{ background: CARD, borderColor: BORDER }} className="mt-3 rounded-2xl border p-4 space-y-4">
            <div>
              <p className="text-xs font-semibold mb-1">Theme</p>
              <p style={{ color: TEXT_MUTED }} className="text-[11px] mb-2">
                Follows you to every device you sign in on.
              </p>
              <div className="flex gap-2">
                {THEME_IDS.map((id) => {
                  const opt = THEMES[id];
                  const chosen = activeTheme.id === id;
                  return (
                    <button key={id} onClick={() => updateSettings({ theme: id })}
                            aria-pressed={chosen}
                            style={{ background: opt.BG, borderColor: chosen ? ACCENT : BORDER,
                                     borderWidth: chosen ? 2 : 1 }}
                            className="flex-1 rounded-xl border px-3 py-2.5 flex items-center gap-2 text-left">
                      <span style={{ background: opt.ACCENT }} className="shrink-0 w-3.5 h-3.5 rounded-full" />
                      <span style={{ color: opt.TEXT_PRIMARY, fontFamily: opt.FONT_BODY }}
                            className="text-xs font-semibold">{opt.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {PROGRAM.usesHeartRate && (
              <div style={{ borderColor: BORDER }} className="border-t pt-4">
                <p className="text-xs font-semibold mb-1">Max heart rate</p>
                <p style={{ color: TEXT_MUTED }} className="text-[11px] mb-2">
                  Turns the percentage zones on cardio days into actual numbers, e.g. "90–95% HRmax (158–166 bpm)".
                  {usesWatchZones(PROGRAM) && " Zones 1–5 follow Garmin by themselves and do not use this number."}
                </p>
                <div className="flex items-center gap-1.5">
                  <input type="text" inputMode="numeric" value={hrMaxDraft} placeholder="e.g. 175"
                         onChange={(e) => setHrMaxDraft(e.target.value)} onBlur={commitHrMax}
                         onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
                         style={{ fontFamily: FONT_MONO, borderColor: BORDER, background: BG, color: TEXT_PRIMARY }}
                         className="w-20 text-sm px-2.5 py-1.5 rounded-lg border" />
                  <span style={{ color: TEXT_MUTED }} className="text-xs">bpm</span>
                </div>
              </div>
            )}

            <div style={{ borderColor: BORDER }} className="border-t pt-4">
              <p className="text-xs font-semibold mb-1">Account &amp; sync</p>
              {!isConfigured() ? (
                <p style={{ color: TEXT_MUTED }} className="text-[11px]">
                  This build is not connected to an account. Everything stays on this device.
                </p>
              ) : authUser ? (
                <>
                  <p style={{ color: TEXT_MUTED }} className="text-[11px] mb-1">
                    Signed in as {authUser.email}
                  </p>
                  <p style={{ color: TEXT_MUTED }} className="text-[11px] mb-2">
                    {!c1Current
                      ? "Saved on this device. Nothing is uploaded until your consent is confirmed."
                      : syncState.status === "syncing"
                      ? "Saving to your account…"
                      : syncState.pendingCount > 0
                      ? `${syncState.pendingCount} change${syncState.pendingCount === 1 ? "" : "s"} waiting for a connection`
                      : syncState.status === "error"
                      ? "No connection — saved on this device, will sync later"
                      : syncState.lastSyncedAt
                      ? `Everything saved · ${new Date(syncState.lastSyncedAt).toLocaleTimeString()}`
                      : "Connected"}
                  </p>
                  <div className="flex gap-1.5">
                    <button onClick={() => (c1Current ? flushNow() : checkConsents(authUser.id))} style={{ borderColor: BORDER }}
                            className="flex-1 text-xs font-semibold py-1.5 rounded-lg border">Sync now</button>
                    <button onClick={() => signOutHere("Signed out. Your log is still here on this device.")}
                            style={{ borderColor: BORDER }}
                            className="flex-1 text-xs font-semibold py-1.5 rounded-lg border">Sign out</button>
                  </div>

                  <div style={{ borderColor: BORDER }} className="border-t mt-3 pt-3">
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <p className="text-xs font-semibold">Share with your coach</p>
                        <p style={{ color: TEXT_MUTED }} className="text-[11px] mt-0.5">
                          {!sharing.linked
                            ? "No coach is linked to this account, so nothing is being shared."
                            : sharing.enabled
                            ? "Your coach can see your logged sessions. Switch this off any time — your log stays exactly as it is, it just stops being visible to them."
                            : "Sharing is off. Your coach cannot see your sessions. Nothing has been deleted — switching it back on makes everything visible again."}
                        </p>
                      </div>
                      {sharing.linked && (
                        <button onClick={async () => {
                                  const next = !sharing.enabled;
                                  setSharingBusy(true);
                                  setSharing((prev) => ({ ...prev, enabled: next }));
                                  const r = await setCoachSharing(next);
                                  setSharingBusy(false);
                                  if (!r.ok) {
                                    // Put the switch back where it was: a failed
                                    // write must never leave the UI claiming a
                                    // privacy setting that did not take effect.
                                    setSharing((prev) => ({ ...prev, enabled: !next }));
                                    setAuthMsg(r.error || "Could not change sharing.");
                                  } else {
                                    setAuthMsg(next ? "Sharing is on." : "Sharing is off.");
                                  }
                                }}
                                disabled={sharingBusy}
                                aria-pressed={Boolean(sharing.enabled)}
                                aria-label="Toggle sharing with your coach"
                                style={{ background: sharing.enabled ? ACCENT : BORDER, opacity: sharingBusy ? 0.6 : 1 }}
                                className="shrink-0 w-11 h-6 rounded-full relative transition-colors">
                          <span style={{ background: KNOB, left: sharing.enabled ? 22 : 3 }}
                                className="absolute top-0.5 w-5 h-5 rounded-full transition-all shadow-sm" />
                        </button>
                      )}
                    </div>
                  </div>

                  <div style={{ borderColor: BORDER }} className="border-t mt-3 pt-3">
                    <p className="text-xs font-semibold">Oura and Polar</p>
                    <p style={{ color: TEXT_MUTED }} className="text-[11px] mt-0.5 mb-2">
                      Bring in sleep, recovery and recorded sessions. Approving access opens Oura or Polar in your
                      browser; come back here afterwards. You can disconnect from their app or website at any time.
                    </p>
                    {[["oura", "Oura"], ["polar", "Polar"]].map(([vendor, label]) => {
                      const conn = connByVendor[vendor];
                      const linked = Boolean(conn) && conn.status !== "revoked";
                      return (
                        <div key={vendor} className="flex items-center justify-between gap-2 mb-1.5">
                          <div className="min-w-0">
                            <p className="text-[11px] font-medium">{label}</p>
                            <p style={{ color: TEXT_MUTED }} className="text-[11px]">
                              {connectionLabel(conn)}
                            </p>
                          </div>
                          <div className="flex gap-1.5 shrink-0">
                            {linked && (
                              <button onClick={async () => {
                                        if (!wearAllowed) {
                                          setWearMsg("Fetching needs your wearable consent: tap Reconnect.");
                                          return;
                                        }
                                        setWearBusy(vendor);
                                        setWearMsg("Fetching…");
                                        const r = await syncVendor(vendor, 30);
                                        const after = await loadWearables(authUser?.id);
                                        if (after.ok) setWearables(after);
                                        setWearBusy(null);
                                        setWearMsg(r.ok ? "Up to date." : r.error || "Could not fetch.");
                                      }}
                                      disabled={wearBusy === vendor}
                                      style={{ borderColor: BORDER, opacity: wearBusy === vendor ? 0.6 : 1 }}
                                      className="text-[11px] font-semibold px-2.5 py-1 rounded-lg border">
                                Fetch
                              </button>
                            )}
                            <button onClick={() => {
                                      // Step 10 Phase 3: no connect without a current C2.
                                      if (consentLoaded && consentStates.C2 === "current") startConnect(vendor);
                                      else { setConsentError(""); setC2Ask(vendor); }
                                    }}
                                    disabled={wearBusy === vendor}
                                    style={{ background: linked ? "transparent" : ACCENT,
                                             color: linked ? TEXT_SECONDARY : ON_ACCENT,
                                             borderColor: BORDER,
                                             opacity: wearBusy === vendor ? 0.6 : 1 }}
                                    className="text-[11px] font-semibold px-2.5 py-1 rounded-lg border">
                              {linked ? "Reconnect" : "Connect"}
                            </button>
                          </div>
                        </div>
                      );
                    })}
                    {garminLine && (
                      <div className="mb-1.5" data-garmin-status="">
                        <p className="text-[11px] font-medium">Garmin</p>
                        <p style={{ color: garminLine.warn ? ACCENT : TEXT_MUTED }} className="text-[11px]">
                          {garminLine.warn ? "⚠ " : ""}{garminLine.text}
                        </p>
                        <p style={{ color: TEXT_MUTED }} className="text-[11px]">
                          Fetched by the server three times a day. Nothing to connect here.
                        </p>
                      </div>
                    )}
                    {foodLine && (
                      <div className="mb-1.5" data-food-status="">
                        <p className="text-[11px] font-medium">MyFitnessPal</p>
                        <p style={{ color: foodLine.warn ? ACCENT : TEXT_MUTED }} className="text-[11px]">
                          {foodLine.warn ? "⚠ " : ""}{foodLine.text}
                        </p>
                        <p style={{ color: TEXT_MUTED }} className="text-[11px]">
                          Sent by HC Webhook on your phone. A number you type yourself always stays.
                        </p>
                      </div>
                    )}
                    {wearMsg && (
                      <p style={{ color: TEXT_MUTED }} className="text-[11px] mt-1">{wearMsg}</p>
                    )}
                  </div>

                  {/* Step 10 Phase 3. The privacy notice names this section by
                      its English title in both languages: keep the two in step. */}
                  <div style={{ borderColor: BORDER }} className="border-t mt-3 pt-3" data-privacy-consents="">
                    <div className="flex items-start justify-between gap-3">
                      <p className="text-xs font-semibold">Privacy and consents</p>
                      <ConsentLangSwitch theme={activeTheme} lang={consentLang} onLang={setConsentLang} />
                    </div>
                    {!consentLoaded ? (
                      <p style={{ color: TEXT_MUTED }} className="text-[11px] mt-1">
                        {consent.status === "unknown" ? CONSENT_UI[consentLang].unknown : "…"}
                      </p>
                    ) : (
                      ["C1", "C2"].map((code) => {
                        const t = CONSENT_UI[consentLang];
                        const st = consentStates[code];
                        const d = consentStates.detail[code];
                        const line = st === "current" ? t.given(fmtConsentDate(d.given_at))
                          : st === "outdated" ? t.outdated(fmtConsentDate(d.given_at), d.text_version)
                          : d.end_reason === "withdrawn" ? t.withdrawn(fmtConsentDate(d.ended_at))
                          : t.none;
                        const asking = withdrawAsk === code;
                        return (
                          <div key={code} className="mt-2" data-consent-row={code}>
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0">
                                <p className="text-[11px] font-medium">{CONSENT_TEXTS[code][`title_${consentLang}`]}</p>
                                <p style={{ color: TEXT_MUTED }} className="text-[11px]">{line}</p>
                              </div>
                              {st !== "none" && !asking && (
                                <button type="button" onClick={() => { setConsentError(""); setWithdrawAsk(code); }}
                                        disabled={consentBusy} style={{ borderColor: BORDER }}
                                        className="shrink-0 text-[11px] font-semibold px-2.5 py-1 rounded-lg border">
                                  {t.withdraw}
                                </button>
                              )}
                            </div>
                            {asking && (
                              <ConsentConfirm theme={activeTheme} text={code === "C1" ? t.withdrawC1 : t.withdrawC2}
                                              backLabel={t.back}
                                              goLabel={code === "C1" ? t.withdrawC1Go : t.withdrawC2Go}
                                              busy={consentBusy}
                                              onBack={() => { setWithdrawAsk(null); setConsentError(""); }}
                                              onGo={() => confirmWithdraw(code)} />
                            )}
                          </div>
                        );
                      })
                    )}
                    {consentError && !consentScreenOpen && !c2Ask && (
                      <p role="alert" style={{ color: ACCENT }} className="text-[11px] mt-2">{consentError}</p>
                    )}
                    <a href={NOTICE_URL} target="_blank" rel="noopener noreferrer" style={{ color: ACCENT }}
                       className="inline-block text-[11px] underline mt-2">{CONSENT_UI[consentLang].notice}</a>
                  </div>
                </>
              ) : (
                <>
                  <p style={{ color: TEXT_MUTED }} className="text-[11px] mb-2">
                    Sign in to back up your log and use it on more than one device. The app works
                    without it — everything just stays on this device.
                  </p>
                  <div className="flex gap-1.5">
                    <input type="email" inputMode="email" value={emailDraft} placeholder="you@example.com"
                           onChange={(e) => setEmailDraft(e.target.value)}
                           style={{ borderColor: BORDER, background: BG, color: TEXT_PRIMARY }}
                           className="flex-1 min-w-0 text-xs px-2.5 py-1.5 rounded-lg border" />
                    <button onClick={async () => {
                              setAuthMsg("Sending…");
                              const r = await sendMagicLink(emailDraft);
                              setCodeSent(r.ok);
                              setAuthMsg(r.ok
                                ? "Check your email. On this phone, type the 6-digit code below."
                                : r.error);
                            }}
                            style={{ background: ACCENT, color: BG }}
                            className="shrink-0 text-xs font-semibold px-3 rounded-lg">Send code</button>
                  </div>
                  {codeSent && (
                    <div className="flex gap-1.5 mt-1.5">
                      <input type="text" inputMode="numeric" autoComplete="one-time-code" value={codeDraft}
                             placeholder="6-digit code" aria-label="Six-digit sign-in code"
                             onChange={(e) => setCodeDraft(e.target.value)}
                             style={{ borderColor: BORDER, background: BG, color: TEXT_PRIMARY, fontFamily: FONT_MONO }}
                             className="flex-1 min-w-0 text-xs px-2.5 py-1.5 rounded-lg border" />
                      <button onClick={async () => {
                                setAuthMsg("Checking…");
                                const r = await verifyCode(emailDraft, codeDraft);
                                if (r.ok) { setCodeSent(false); setCodeDraft(""); setAuthMsg("Signed in."); }
                                else setAuthMsg(r.error);
                              }}
                              style={{ background: ACCENT, color: BG }}
                              className="shrink-0 text-xs font-semibold px-3 rounded-lg">Sign in</button>
                    </div>
                  )}
                </>
              )}
              {authMsg && <p style={{ color: TEXT_MUTED }} className="text-[11px] mt-2">{authMsg}</p>}
            </div>

            {/* Signed in, the log already syncs, and Restore would overwrite the
                cloud copy with whatever is pasted — so the box is signed-out only. */}
            {!authUser && (
              <div style={{ borderColor: BORDER }} className="border-t pt-4">
                <p className="text-xs font-semibold mb-1">Backup</p>
                <p style={{ color: TEXT_MUTED }} className="text-[11px] mb-2">
                  Your log lives on this device. Copy a backup now and then, and keep it somewhere safe.
                </p>
                <div className="flex gap-1.5 mb-2">
                  <button onClick={exportBackup} style={{ borderColor: BORDER }}
                          className="flex-1 text-xs font-semibold py-1.5 rounded-lg border">Show backup</button>
                  <button onClick={copyBackup} style={{ borderColor: BORDER }}
                          className="flex-1 text-xs font-semibold py-1.5 rounded-lg border">{copyStatus || "Copy"}</button>
                </div>
                <textarea value={backupText} onChange={(e) => setBackupText(e.target.value)} rows={3}
                          placeholder="Backup appears here — or paste one to restore"
                          style={{ fontFamily: FONT_MONO, background: BG, borderColor: BORDER }}
                          className="w-full text-[10px] p-2 rounded-lg border" />
                <div className="flex items-center justify-between mt-2">
                  <button onClick={importBackup} style={{ color: ACCENT }} className="text-[11px] font-semibold">
                    Restore from above
                  </button>
                  {importStatus && <span style={{ color: TEXT_MUTED }} className="text-[11px]">{importStatus}</span>}
                </div>
              </div>
            )}
            {/* Where today's programme came from. Worth showing: "compiled" after
                a coach has published means delivery is not reaching this app,
                and that is otherwise invisible. */}
            <p style={{ color: TEXT_MUTED }} className="text-[10px]">
              v{APP_VERSION} · programme {PROGRAM_SOURCE.source}
              {PROGRAM_SOURCE.rowId ? ` (${PROGRAM_SOURCE.rowId})` : ""}
              {programUpdate
                ? ` · update ready: ${programUpdate.name || programUpdate.rowId} — reopen the app`
                : ""}
            </p>
          </div>
        )}

        {view === "today" && (
          <>
            {/* A new programme is waiting. It is NOT applied here: a client
                standing in the gym must not have the session swapped as they
                read it. The notice says what is ready and offers the reload;
                the client decides when. Dismissal lasts this session only. */}
            {programUpdate && !programNoticeHidden && (
              <div style={{ background: TINT.soft, borderColor: ACCENT }}
                   className="flex items-center justify-between gap-2 rounded-xl border px-3 py-2 mb-3 mt-3">
                <p className="text-xs">
                  <span className="font-semibold">New programme ready</span>
                  {" — "}
                  <span className="italic">{programUpdate.name || programUpdate.rowId}</span>.
                  {" "}Reopen the app to start it.
                </p>
                <div className="flex items-center gap-2.5 shrink-0">
                  <button onClick={() => window.location.reload()} style={{ color: ACCENT }}
                          className="text-xs font-semibold">Reopen now</button>
                  <button onClick={() => setProgramNoticeHidden(true)} aria-label="Dismiss"
                          style={{ color: TEXT_MUTED }} className="text-xs font-semibold">Later</button>
                </div>
              </div>
            )}
            {dayOffset === 0 && weekReview && (
              <WeekReviewCard key={weekReview.week} review={weekReview} theme={activeTheme} onDone={finishReview} />
            )}
            {/* Sick / travel / injured. One tap clears the day's training
                everywhere; tapping the active reason again restores it. */}
            <div className="flex items-center gap-1.5 mt-3 flex-wrap">
              <span style={{ color: TEXT_MUTED }} className="text-[11px] mr-0.5">Skip day:</span>
              {SKIP_REASONS.map((r) => {
                const on = info.skip === r.value;
                return (
                  <button key={r.value}
                          onClick={() => setSkip(viewedDate, on ? null : r.value)}
                          aria-pressed={on}
                          style={{
                            background: on ? CATS.check.color : "transparent",
                            color: on ? ON_ACCENT : TEXT_SECONDARY,
                            borderColor: on ? CATS.check.color : BORDER,
                          }}
                          className="text-[11px] font-semibold px-2.5 py-1 rounded-lg border">
                    {r.label}
                  </button>
                );
              })}
              {info.skip && (
                <button onClick={() => setSkip(viewedDate, null)} style={{ color: ACCENT }}
                        className="text-[11px] font-semibold ml-0.5">
                  Clear
                </button>
              )}
            </div>

            <div className="flex items-center gap-2 mt-3 flex-wrap">
              {info.skip && (
                <span style={{ background: BADGE.neutral.tint, color: CATS.check.color, borderColor: BADGE.neutral.border }}
                      className="text-[11px] px-2 py-0.5 rounded-full border font-medium flex items-center gap-1">
                  <Ban size={11} /> {info.skipLabel} day
                </span>
              )}
              {ramp && (
                <span style={{ background: BADGE.ramp.tint, color: BADGE.ramp.text, borderColor: BADGE.ramp.border }}
                      className="text-[11px] px-2 py-0.5 rounded-full border font-medium">
                  Week {weeksSinceStart(viewedDate) + 1} · easing in
                </span>
              )}
              {gentler && (
                <span style={{ background: BADGE.gentler.tint, color: ACCENT, borderColor: BADGE.gentler.border }}
                      className="text-[11px] px-2 py-0.5 rounded-full border font-medium">
                  Gentler week
                </span>
              )}
              {plannedChanged(info) && (
                <span style={{ background: BADGE.moved.tint, color: BADGE.moved.text, borderColor: BADGE.moved.border }}
                      className="text-[11px] px-2 py-0.5 rounded-full border font-medium">
                  Rearranged
                </span>
              )}
              {dayOffset !== 0 && (
                <button onClick={() => setDayOffset(0)} style={{ color: ACCENT }} className="text-[11px] font-semibold">
                  Back to today
                </button>
              )}
            </div>

            <div className="flex items-center gap-4 mt-5">
              <div style={{ width: size, height: size }} className="relative shrink-0">
                <svg width={size} height={size}>
                  <defs>
                    <linearGradient id="ring" x1="0%" y1="0%" x2="100%" y2="100%">
                      <stop offset="0%" stopColor={ACCENT} />
                      <stop offset="100%" stopColor={ACCENT_2} />
                    </linearGradient>
                  </defs>
                  <circle cx={size / 2} cy={size / 2} r={radius} fill="none" stroke={BORDER} strokeWidth={stroke} />
                  <circle cx={size / 2} cy={size / 2} r={radius} fill="none" stroke="url(#ring)" strokeWidth={stroke}
                          strokeLinecap="round" strokeDasharray={circ} strokeDashoffset={circ * (1 - pct)}
                          transform={`rotate(-90 ${size / 2} ${size / 2})`}
                          style={{ transition: "stroke-dashoffset 300ms ease" }} />
                </svg>
                <div className="absolute inset-0 flex items-center justify-center">
                  <span style={{ fontFamily: FONT_MONO }} className="text-base font-semibold">{Math.round(pct * 100)}%</span>
                </div>
              </div>
              <div>
                <p style={{ fontFamily: FONT_MONO }} className="text-sm">{doneCount} of {countable.length} done</p>
                <p style={{ color: TEXT_MUTED }} className="text-xs mt-0.5">
                  {dayOffset === 0 ? "Tick things off as you go" : dayOffset < 0 ? "Past day — edits save to that day" : "Coming up"}
                </p>
              </div>
            </div>
          </>
        )}

        {view === "train" && (
          <div className="flex items-center gap-2 mt-3 flex-wrap">
            {trainTasks.length > 0 && (
              <span style={{ fontFamily: FONT_MONO, color: TEXT_SECONDARY }} className="text-xs">
                {trainDone} of {trainTasks.length} exercises done
              </span>
            )}
            {trainTasks.length > 0 && ramp && (
              <span style={{ background: BADGE.ramp.tint, color: BADGE.ramp.text, borderColor: BADGE.ramp.border }}
                    className="text-[11px] px-2 py-0.5 rounded-full border font-medium">
                Week {weeksSinceStart(viewedDate) + 1} · easing in
              </span>
            )}
            {trainTasks.length > 0 && gentler && (
              <span style={{ background: BADGE.gentler.tint, color: ACCENT, borderColor: BADGE.gentler.border }}
                    className="text-[11px] px-2 py-0.5 rounded-full border font-medium">
                Gentler week
              </span>
            )}
            {dayOffset !== 0 && (
              <button onClick={() => setDayOffset(0)} style={{ color: ACCENT }} className="text-[11px] font-semibold">
                Back to today
              </button>
            )}
          </div>
        )}
      </div>

      {(view === "today" || view === "train") && (
        <BreakBanner rule={viewedProgram.breakRule} state={dayBreak} program={viewedProgram} dayKey={viewedKey}
                     picked={rec?.choices?.[viewedProgram.breakRule?.test?.id]}
                     onPick={(v) => setChoice(viewedProgram.breakRule.test, v)} />
      )}

      {/* ------------------------------- Train -------------------------------- */}
      {view === "train" && trainSections.length === 0 && (
        <div className="px-4 max-w-md mx-auto">
          <div style={{ background: CARD, borderColor: BORDER }} className="rounded-2xl border p-5 text-center">
            <Dumbbell size={20} style={{ color: TEXT_MUTED }} className="mx-auto mb-2" />
            <p className="text-sm font-semibold">
              {info.skip ? `${info.skipLabel} day — training cleared` : "No strength session this day"}
            </p>
            {nextStrength ? (
              <>
                <p style={{ color: TEXT_MUTED }} className="text-xs mt-1">
                  Next: {nextStrength.label} · {nextStrength.date.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" })}
                </p>
                <button onClick={() => setDayOffset(daysBetween(today, nextStrength.date))}
                        style={{ color: ACCENT, borderColor: ACCENT }}
                        className="mt-3 text-xs font-semibold px-3 py-1.5 rounded-lg border">
                  Go to that day
                </button>
              </>
            ) : (
              <p style={{ color: TEXT_MUTED }} className="text-xs mt-1">None scheduled in the next six weeks.</p>
            )}
          </div>
        </div>
      )}

      {/* ------------------------------- Today -------------------------------- */}
      {(view === "today" || (view === "train" && trainSections.length > 0)) && (
        <div className="px-4 max-w-md mx-auto space-y-3">
          {view === "today" && cardioWeek !== null && (
            <p style={{ fontFamily: FONT_MONO, color: TEXT_SECONDARY }} className="text-xs px-1">
              Cardio this week: {cardioWeek} min
            </p>
          )}
          {(view === "train" ? trainSections : sections).map((section) => {
            const inTrain = view === "train";
            const cat = CATS[section.cat] || CATS.check;
            const Icon = cat.Icon;
            const plainIds = section.tasks.filter((t) => (!t.type || t.type === "exercise") && !t.paused).map((t) => t.id);
            const allDone = plainIds.length > 0 && plainIds.every((id) => rec?.done?.[id]);
            const hasTasks = section.tasks.length > 0;
            const defaultOpen = !["strength", "mobility"].includes(section.key) && !section.paused;
            const isOpen = inTrain || (sectionOpen[section.key] !== undefined ? sectionOpen[section.key] : defaultOpen);
            const toggle = hasTasks && !inTrain;

            // Today: strength collapses to a summary. The session itself is
            // logged in Train; ticks and "All" still work here unchanged.
            if (!inTrain && section.cat === "strength") {
              const sTasks = countableTasks([section]);
              const sDone = sTasks.filter((t) => isTaskDone(t, rec)).length;
              return (
                <div key={section.key} style={{ background: CARD, borderColor: BORDER }}
                     className="rounded-2xl border overflow-hidden">
                  <div style={{ borderLeftColor: cat.color }} className="border-l-4 px-4 py-3">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <Icon size={15} style={{ color: cat.color }} className="shrink-0" />
                        <h2 style={{ fontFamily: FONT_DISPLAY }} className="text-sm font-semibold truncate">{section.title}</h2>
                      </div>
                      <div className="flex items-center gap-3 shrink-0">
                        {section.paused ? <BreakBadge /> : (
                          <span style={{ fontFamily: FONT_MONO, color: TEXT_SECONDARY }} className="text-[11px]">
                            {sDone}/{sTasks.length}
                          </span>
                        )}
                        {plainIds.length > 0 && (
                          <button onClick={() => markSection(plainIds, !allDone)}
                                  style={{ color: cat.color }} className="text-[11px] font-semibold">
                            {allDone ? "Clear" : "All"}
                          </button>
                        )}
                      </div>
                    </div>
                    {(section.key === "activity" ? extrasSubtitle(info.activities) : section.subtitle) && (
                      <p style={{ color: TEXT_MUTED }} className="text-[12px] mt-1">{section.key === "activity" ? extrasSubtitle(info.activities) : section.subtitle}</p>
                    )}
                    {section.breakNote && <p style={{ color: TEXT_SECONDARY }} className="text-[12px] mt-1">{section.breakNote}</p>}
                    <button onClick={() => { setView("train"); window.scrollTo(0, 0); }}
                            style={{ color: cat.color, borderColor: cat.color }}
                            className="mt-2.5 w-full text-xs font-semibold py-2 rounded-lg border flex items-center justify-center gap-1.5">
                      <Dumbbell size={13} /> Open in Train <ChevronRight size={13} />
                    </button>
                    <SessionLines sessions={info.sessions} slot={section.key} color={cat.color} />
                    <NonCardioOffers workouts={dayMatches.nonCardioOnPlan[section.key]} program={viewedProgram} color={cat.color}
                                     onAck={(w) => recordSession(viewedDate, w, section.key, info.slots[section.key], viewedProgram)} />
                  </div>
                </div>
              );
            }

            return (
              <div key={section.key} style={{ background: CARD, borderColor: BORDER }}
                   className="rounded-2xl border overflow-hidden">
                <div role={toggle ? "button" : undefined} tabIndex={toggle ? 0 : undefined}
                     onClick={() => toggle && setSectionOpen((p) => ({ ...p, [section.key]: !isOpen }))}
                     onKeyDown={(e) => { if (toggle && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); setSectionOpen((p) => ({ ...p, [section.key]: !isOpen })); } }}
                     style={{ borderLeftColor: cat.color }}
                     className={`border-l-4 px-4 py-3 ${toggle ? "cursor-pointer select-none" : ""}`}>
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <Icon size={15} style={{ color: cat.color }} className="shrink-0" />
                      <h2 style={{ fontFamily: FONT_DISPLAY }} className="text-sm font-semibold truncate">{section.title}</h2>
                    </div>
                    <div className="flex items-center gap-3 shrink-0">
                      {section.paused && <BreakBadge />}
                      {plainIds.length > 0 && (
                        <button onClick={(e) => { e.stopPropagation(); markSection(plainIds, !allDone); }}
                                style={{ color: cat.color }} className="text-[11px] font-semibold">
                          {allDone ? "Clear" : "All"}
                        </button>
                      )}
                      {toggle && (
                        <ChevronDown size={16} style={{ color: TEXT_MUTED, transform: isOpen ? "rotate(180deg)" : "none", transition: "transform 200ms" }} />
                      )}
                    </div>
                  </div>
                  {(section.key === "activity" ? extrasSubtitle(info.activities) : section.subtitle) && (
                    <p style={{ color: TEXT_MUTED }} className="text-[12px] mt-1">{section.key === "activity" ? extrasSubtitle(info.activities) : section.subtitle}</p>
                  )}
                  {section.breakNote && <p style={{ color: TEXT_SECONDARY }} className="text-[12px] mt-1">{section.breakNote}</p>}
                  {(() => {
                    if (inTrain || !viewedProgram.slots.includes(section.key) || !info.slots[section.key]) return null;
                    const blk = blocksFor(viewedProgram, section.key)[info.slots[section.key]];
                    const cardio = blk && blk.cardio;
                    if (!cardio) return null;
                    const parts = cardioTargetParts(cardio, settings.hrMax, viewedProgram, watchZonesFor(viewedDate));
                    if (!parts.length && !cardio.note) return null;
                    return (
                      <div className="mt-1.5">
                        {parts.length > 0 && (
                          <p style={{ fontFamily: FONT_MONO, color: TEXT_SECONDARY }} className="text-[11px]">
                            Target: {parts.join(" \u00b7 ")}
                          </p>
                        )}
                        {cardio.note && <p style={{ color: TEXT_MUTED }} className="text-[11px] mt-0.5">{cardio.note}</p>}
                      </div>
                    );
                  })()}
                </div>

                  {!inTrain && dayMatches.planned[section.key] && (() => {
                    const { workout: w, taskId, block } = dayMatches.planned[section.key];
                    const mine = rec?.numbers?.[taskId];
                    const has = typeof mine === "number";
                    return (
                      <div style={{ borderLeftColor: cat.color }} className="border-l-4 px-4 pb-3 -mt-1">
                        <WorkoutOffer label={`Recorded by your watch${w.vendor ? ` \u00b7 ${w.vendor}` : ""}`}
                                      text={workoutSummary(w, viewedProgram)}
                                      confirmLabel={has ? "Keep mine" : "Confirm"}
                                      color={cat.color}
                                      onConfirm={() => confirmPlannedWorkout(viewedDate, w, block)}
                                      onDismiss={() => dismissWorkout(viewedDate, w)} />
                        {has && (
                          <p style={{ color: TEXT_MUTED }} className="text-[10px] mt-1">
                            You already logged {fmtMin(mine)}. Your entry is kept.
                          </p>
                        )}
                      </div>
                    );
                  })()}

                {((dayMatches.nonCardioOnPlan[section.key] || []).length > 0 || (info.sessions || []).some((a) => a.slot === section.key)) && (
                  <div style={{ borderLeftColor: cat.color }} className="border-l-4 px-4 pb-3 -mt-1">
                    <SessionLines sessions={info.sessions} slot={section.key} color={cat.color} />
                    <NonCardioOffers workouts={dayMatches.nonCardioOnPlan[section.key]} program={viewedProgram} color={cat.color}
                                     onAck={(w) => recordSession(viewedDate, w, section.key, info.slots[section.key], viewedProgram)} />
                  </div>
                )}

                {hasTasks && isOpen && (
                  <div style={{ borderColor: BORDER }} className="border-t">
                    {section.tasks.map((task, i) => {
                      const border = { borderColor: BORDER, borderTopWidth: i === 0 ? 0 : 1 };

                      if (task.type === "scale") {
                        const value = rec?.scales?.[task.id];
                        const has = value != null;
                        return (
                          <div key={task.id} style={border} className="px-4 py-3">
                            <div className="flex items-center gap-3">
                              <span style={{ background: has ? cat.color : "transparent", borderColor: has ? cat.color : BORDER }}
                                    className="shrink-0 w-5 h-5 rounded-full border-2 flex items-center justify-center">
                                {has && <Check size={12} strokeWidth={3} color={ON_ACCENT} />}
                              </span>
                              <div className="min-w-0">
                                <p className="text-sm font-medium">{task.name}</p>
                                <p style={{ color: TEXT_MUTED }} className="text-[11px]">{task.presc}</p>
                              </div>
                            </div>
                            <div className="flex gap-1.5 mt-2 ml-8">
                              {task.scale.map((n) => (
                                <button key={n} onClick={() => setScale(task.id, n)}
                                        style={{
                                          background: value === n ? cat.color : "transparent",
                                          color: value === n ? ON_ACCENT : TEXT_SECONDARY,
                                          borderColor: value === n ? cat.color : BORDER,
                                        }}
                                        className="w-9 h-9 text-sm font-semibold rounded-lg border">
                                  {n}
                                </button>
                              ))}
                            </div>
                            {(() => {
                              // The break rule's extra question, asked only at a score
                              // that matters. A "yes" counts as breakAt (break-rule.js).
                              const rule = viewedProgram.breakRule;
                              const flag = rule && rule.scaleId === task.id && rule.flag;
                              if (!flag || !has || value < rule.cautionAt) return null;
                              const answer = rec?.choices?.[flag.id];
                              return (
                                <div data-break-flag="" className="mt-2.5 ml-8">
                                  <p className="text-xs font-medium">{flag.label}</p>
                                  <div className="flex gap-1.5 mt-1.5">
                                    {[["yes", "Yes"], ["no", "No"]].map(([v, label]) => (
                                      <button key={v} aria-pressed={answer === v}
                                              onClick={() => setChoice(flag, answer === v ? null : v)}
                                              style={{
                                                background: answer === v ? cat.color : "transparent",
                                                color: answer === v ? ON_ACCENT : TEXT_SECONDARY,
                                                borderColor: answer === v ? cat.color : BORDER,
                                              }}
                                              className="text-xs font-semibold px-3 py-1.5 rounded-lg border">
                                        {label}
                                      </button>
                                    ))}
                                  </div>
                                  {answer === "yes" && flag.advice && (
                                    <p style={{ background: TINT.soft, color: ACCENT, borderColor: TINT.softBorder }}
                                       className="text-[11px] mt-2 px-2 py-1 rounded-md border">{flag.advice}</p>
                                  )}
                                </div>
                              );
                            })()}
                          </div>
                        );
                      }

                      if (task.type === "choice") {
                        const picked = rec?.choices?.[task.id];
                        const has = typeof picked === "string";
                        const isZero = has && task.zeroOption && picked === task.zeroOption;
                        const countKey = `num:${task.countId}`;
                        const countVal = task.countId ? rec?.numbers?.[task.countId] : null;
                        // `multi` choices are stored as one comma-joined string in option
                        // order, so the task stays "done" (a string) for every reader; the
                        // last option un-picked stores null, which un-ticks it. Single
                        // choices behave exactly as before.
                        const sel = task.multi && has ? picked.split(",") : [];
                        const isOn = (v) => (task.multi ? sel.includes(v) : picked === v);
                        const pick = (v) => {
                          if (!task.multi) { setChoice(task, picked === v ? null : v); return; }
                          const next = task.options.map((o) => o.value).filter((x) => (x === v ? !isOn(x) : isOn(x)));
                          setChoice(task, next.length ? next.join(",") : null);
                        };
                        return (
                          <div key={task.id} style={border} className="px-4 py-3">
                            <div className="flex items-center gap-3">
                              <span style={{ background: has ? cat.color : "transparent", borderColor: has ? cat.color : BORDER }}
                                    className="shrink-0 w-5 h-5 rounded-full border-2 flex items-center justify-center">
                                {has && <Check size={12} strokeWidth={3} color={ON_ACCENT} />}
                              </span>
                              <div className="min-w-0">
                                <p className="text-sm font-medium">{task.name}</p>
                                <p style={{ color: TEXT_MUTED }} className="text-[11px]">{task.presc}</p>
                              </div>
                            </div>
                            {/* Options may carry a `video` (a follow-along session to pick from).
                                Those render one per row with a Watch link that opens the video
                                WITHOUT picking it — picking is the tick. Options without a video
                                (Alcohol) render exactly as before. */}
                            {task.options.some((opt) => opt.video) ? (
                              <div className="flex flex-col gap-1.5 mt-2 ml-8">
                                {task.options.map((opt) => (
                                  <div key={opt.value} className="flex items-center gap-2">
                                    <button onClick={() => pick(opt.value)}
                                            style={{
                                              background: isOn(opt.value) ? cat.color : "transparent",
                                              color: isOn(opt.value) ? ON_ACCENT : TEXT_SECONDARY,
                                              borderColor: isOn(opt.value) ? cat.color : BORDER,
                                            }}
                                            className="flex-1 min-w-0 text-left text-xs font-semibold px-3 py-1.5 rounded-lg border">
                                      {opt.label}
                                    </button>
                                    {opt.video && (
                                      <a href={opt.video} target="_blank" rel="noopener noreferrer"
                                         aria-label={`Watch ${opt.label}`}
                                         style={{ color: cat.color }}
                                         className="shrink-0 text-[11px] font-semibold flex items-center gap-1 px-1 py-1.5">
                                        Watch <ExternalLink size={11} />
                                      </a>
                                    )}
                                  </div>
                                ))}
                              </div>
                            ) : (
                              <div className="flex gap-1.5 mt-2 ml-8 flex-wrap">
                                {task.options.map((opt) => (
                                  <button key={opt.value}
                                          onClick={() => pick(opt.value)}
                                          style={{
                                            background: isOn(opt.value) ? cat.color : "transparent",
                                            color: isOn(opt.value) ? ON_ACCENT : TEXT_SECONDARY,
                                            borderColor: isOn(opt.value) ? cat.color : BORDER,
                                          }}
                                          className="text-xs font-semibold px-3 py-1.5 rounded-lg border">
                                    {opt.label}
                                  </button>
                                ))}
                              </div>
                            )}
                            {has && !isZero && task.countId && (
                              <div className="flex items-center gap-1.5 mt-2 ml-8">
                                <span style={{ color: TEXT_MUTED }} className="text-[11px]">
                                  {task.countLabel || "How many?"}
                                </span>
                                <input type="text" inputMode="decimal"
                                       aria-label={`${task.name}, ${task.countUnit || ""}`}
                                       placeholder={task.countUnit || ""}
                                       value={loadDrafts[countKey] ?? (typeof countVal === "number" ? String(countVal) : "")}
                                       onChange={(e) => setLoadDrafts((p2) => ({ ...p2, [countKey]: e.target.value }))}
                                       onBlur={(e) => commitNumber(task.countId, e.target.value)}
                                       onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
                                       style={{ fontFamily: FONT_MONO, borderColor: BORDER, background: BG, color: TEXT_PRIMARY }}
                                       className="w-14 text-right text-sm px-2 py-1 rounded-md border" />
                                <span style={{ color: TEXT_MUTED }} className="text-xs">{task.countUnit}</span>
                              </div>
                            )}
                          </div>
                        );
                      }

                      if (task.type === "number") {
                        const value = rec?.numbers?.[task.id];
                        const has = typeof value === "number";
                        const draftKey = `num:${task.id}`;
                        // Targets colour the tick: green when met, category
                        // colour when logged but missed. No target = neutral.
                        const met = targetMet(task, rec);
                        const dotColor = met === true ? OK_COLOR : cat.color;
                        const diff = has && task.target != null ? Math.round(value - task.target) : null;
                        const fedDay = foodDays[viewedKey]?.numbers[task.id] !== undefined ? foodDays[viewedKey] : null;
                        return (
                          <div key={task.id} style={border} className="flex items-center gap-3 px-4 py-3">
                            <span style={{ background: has ? dotColor : "transparent", borderColor: has ? dotColor : BORDER }}
                                  className="shrink-0 w-5 h-5 rounded-full border-2 flex items-center justify-center">
                              {has && <Check size={12} strokeWidth={3} color={ON_ACCENT} />}
                            </span>
                            <div className="flex-1 min-w-0">
                              <p className="text-sm font-medium">{task.name}</p>
                              <p style={{ fontFamily: FONT_MONO, color: met === false ? cat.color : TEXT_MUTED }}
                                 className="text-[11px] mt-0.5">
                                {task.presc}
                                {diff != null && ` · ${diff > 0 ? "+" : ""}${diff}`}
                              </p>
                              {isFilled(rec, task.id) && (
                                <p data-filled="" style={{ color: TEXT_MUTED }} className="text-[11px]">
                                  MyFitnessPal{fedDay ? ` · ${fedDay.meals} ${fedDay.meals === 1 ? "meal" : "meals"}` : ""}
                                </p>
                              )}
                            </div>
                            <div className="flex items-center gap-1.5 shrink-0">
                              <input type="text" inputMode={task.unit === TIME_UNIT ? "text" : "decimal"}
                                     aria-label={`${task.name}, ${task.unit}`}
                                     placeholder={task.unit}
                                     value={loadDrafts[draftKey] ?? (has ? (task.unit === TIME_UNIT ? formatTime(value) : String(value)) : "")}
                                     onChange={(e) => setLoadDrafts((p2) => ({ ...p2, [draftKey]: e.target.value }))}
                                     onBlur={(e) => {
                                       commitNumber(task.id, e.target.value);
                                       // A cleared field fills itself again from the meals: show that,
                                       // not the emptiness that was typed.
                                       if (fedDay) setLoadDrafts((p2) => { const n = { ...p2 }; delete n[draftKey]; return n; });
                                     }}
                                     onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
                                     style={{ fontFamily: FONT_MONO, borderColor: BORDER, background: BG, color: TEXT_PRIMARY }}
                                     className={`${task.unit === TIME_UNIT ? "w-20" : "w-16"} text-right text-sm px-2 py-1 rounded-md border`} />
                              {task.unit !== TIME_UNIT && <span style={{ color: TEXT_MUTED }} className="text-xs">{task.unit}</span>}
                            </div>
                          </div>
                        );
                      }
                      if (task.type === "notes") {
                        return (
                          <div key={task.id} style={border} className="px-4 py-3">
                            <p className="text-sm font-medium mb-1.5">{task.name}</p>
                            <textarea value={notesDraft ?? (rec?.notes || "")} onChange={(e) => setNotesDraft(e.target.value)}
                                      onBlur={() => { commitNotes(); setNotesDraft(null); }} placeholder={task.presc} rows={2}
                                      style={{ borderColor: BORDER, background: BG }}
                                      className="w-full text-xs p-2 rounded-lg border resize-none" />
                          </div>
                        );
                      }

                      const checked = task.viaTaskId ? isTaskDone(task, rec) : Boolean(rec?.done?.[task.id]);
                      const actEntry = section.key === "activity" ? info.activities.find((a) => "act-" + a.id === task.id) : null;
                      const basePresc = (actEntry && extraDetail(actEntry, settings.hrMax, viewedProgram, watchZonesFor(viewedDate))) || task.presc;
                      // A steps task shows the day's count beside its target. No
                      // Oura connection: the presc alone, as before.
                      const autoSteps = task.auto && task.auto.source === "steps" && hasOura
                        ? (typeof ouraSteps[viewedKey] === "number"
                          ? ` · ${Math.round(ouraSteps[viewedKey]).toLocaleString("en-US")} / ${Number(task.auto.min).toLocaleString("en-US")} steps`
                          : " · steps not synced yet")
                        : "";
                      const taskPresc = basePresc ? basePresc + autoSteps : autoSteps.replace(/^ · /, "");
                      const sub = rec?.subs?.[task.id];
                      const isSub = Boolean(sub?.name);
                      const collapsible = section.cat === "strength" || section.cat === "mobility";
                      const open = inTrain || Boolean(expanded[task.id]);

                      return (
                        <div key={task.id} style={border}>
                          <div role="button" tabIndex={0}
                               onClick={() => toggleTask(task.id, checked)}
                               onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggleTask(task.id, checked); } }}
                               className="flex items-center gap-3 px-4 py-3 cursor-pointer select-none">
                            <span style={{ background: checked || isSub ? cat.color : "transparent", borderColor: checked || isSub ? cat.color : BORDER }}
                                  className="shrink-0 w-5 h-5 rounded-full border-2 flex items-center justify-center">
                              {isSub ? <Repeat size={11} strokeWidth={3} color={ON_ACCENT} /> : checked && <Check size={12} strokeWidth={3} color={ON_ACCENT} />}
                            </span>
                            <div className="flex-1 min-w-0">
                              <p style={{ color: (checked && !isSub) || task.paused ? TEXT_MUTED : TEXT_PRIMARY, textDecoration: checked && !isSub ? "line-through" : "none" }}
                                 className="text-sm font-medium truncate">
                                {isSub ? sub.name : task.name}
                              </p>
                              {!collapsible && <p style={{ fontFamily: FONT_MONO, color: TEXT_MUTED }} className="text-[11px] mt-0.5">{taskPresc}</p>}
                            </div>
                            {task.paused && (section.cat === "strength" || !section.paused) && <BreakBadge />}
                            {inTrain ? null : collapsible ? (
                              <button onClick={(e) => { e.stopPropagation(); setExpanded((p) => ({ ...p, [task.id]: !open })); }}
                                      aria-label={open ? "Hide detail" : "Show detail"} aria-expanded={open}
                                      style={{ color: TEXT_MUTED }} className="shrink-0 p-1">
                                <ChevronDown size={16} style={{ transform: open ? "rotate(180deg)" : "none", transition: "transform 200ms" }} />
                              </button>
                            ) : task.video ? (
                              <a href={task.video} target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()}
                                 style={{ color: cat.color }} className="shrink-0 p-1.5" aria-label="Watch demonstration">
                                <ExternalLink size={14} />
                              </a>
                            ) : null}
                          </div>

                          {collapsible && open && (
                            <div className="px-4 pb-3 pl-12 -mt-1 space-y-2">
                              <div className="flex items-center gap-2 flex-wrap">
                                <span style={{ fontFamily: FONT_MONO, color: TEXT_SECONDARY, background: BG, borderColor: BORDER }}
                                      className="text-[11px] px-2 py-1 rounded-md border">{task.presc}</span>
                                {task.video && (
                                  <a href={task.video} target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()}
                                     style={{ color: cat.color }} className="text-[11px] font-semibold flex items-center gap-1">
                                    Watch <ExternalLink size={11} />
                                  </a>
                                )}
                              </div>
                              {task.detail && <p style={{ color: TEXT_SECONDARY }} className="text-[11px]">{task.detail}</p>}

                              {section.cat === "strength" && (() => {
                                const count = setCountFor(task, ramp);
                                const lk = loadKeyFor(task.id, rec);
                                const swapped = Boolean(sub?.name);
                                const ownLast = lastLoads[lk];
                                // "Last" is the NEWEST earlier log of the movement being done
                                // now, whichever slot it was logged in. Own slot wins a tie.
                                const moveLast = lastLoadsMovement[slugify(swapped ? sub.name : task.name)];
                                const last = moveLast && (!ownLast || moveLast.dateObj > ownLast.dateObj) ? moveLast : ownLast;
                                const lastFromElsewhere = Boolean(last && last !== ownLast);
                                const lastNote = lastExNotes[task.id];
                                // On a break: the set boxes wait behind "Do it anyway". Sets
                                // already logged today are never hidden.
                                const anywayKey = `${viewedKey}:${task.id}`;
                                const held = Boolean(task.paused) && !breakAnyway[anywayKey]
                                  && !(rec?.loads?.[lk] || []).some((e) => e?.w != null || e?.r != null);
                                return (
                                  <>
                                    {lastNote && (
                                      <p style={{ background: TINT.soft, color: ACCENT, borderColor: TINT.softBorder }}
                                         className="text-[11px] px-2 py-1 rounded-md border">📌 {noteDateLabel(lastNote.day)}: {lastNote.note}</p>
                                    )}
                                    {rec?.exNotes?.[task.id] && (
                                      <p style={{ background: TINT.soft, color: ACCENT, borderColor: TINT.softBorder }}
                                         className="text-[11px] px-2 py-1 rounded-md border">📌 {viewedKey === todayKey ? "Today" : noteDateLabel(viewedKey)}: {rec.exNotes[task.id]}</p>
                                    )}
                                    {held && (
                                      <button onClick={(e) => { e.stopPropagation(); setBreakAnyway((p) => ({ ...p, [anywayKey]: true })); }}
                                              style={{ color: TEXT_SECONDARY, borderColor: BORDER }}
                                              className="text-[11px] font-semibold px-2.5 py-1.5 rounded-lg border">
                                        Do it anyway
                                      </button>
                                    )}
                                    {!held && last && (
                                      <p style={{ color: TEXT_MUTED }} className="text-[11px]">
                                        {lastFromElsewhere ? "Last (in another session): " : "Last: "}{last.entries.map((e) => (e?.w != null ? `${e.w}${e.r != null ? `×${e.r}` : ""}` : "–")).join(", ")}
                                        {" · "}{daysBetween(last.dateObj, viewedDate)}d ago
                                      </p>
                                    )}
                                    {!last && swapped && (
                                      <p style={{ color: TEXT_MUTED }} className="text-[11px]">
                                        First time doing this — no previous data
                                      </p>
                                    )}
                                    {!held && <div className="flex gap-2 flex-wrap">
                                      {Array.from({ length: count }).map((_, si) => {
                                        const wKey = `${lk}:${si}:w`, rKey = `${lk}:${si}:r`;
                                        const le = last?.entries?.[si];
                                        // What is already stored for this set today. The inputs fall
                                        // back to it when no draft exists — the same pattern the
                                        // number tasks use. Drafts are only seeded when the viewed DAY
                                        // changes, so before this fallback a cold start (app closed,
                                        // refreshed, or reloaded by the phone) showed today's logged
                                        // sets as empty, and tapping through an empty box wrote null
                                        // over the stored value.
                                        const se = rec?.loads?.[lk]?.[si];
                                        return (
                                          <div key={si} className="flex flex-col items-center gap-0.5">
                                            <span style={{ color: TEXT_MUTED }} className="text-[9px] uppercase tracking-wide">Set {si + 1}</span>
                                            <div className="flex gap-1">
                                              <input type="text" inputMode="decimal" aria-label={`${task.name} set ${si + 1} kg`}
                                                     placeholder={le?.w != null ? String(le.w) : "kg"}
                                                     value={loadDrafts[wKey] ?? (se?.w != null ? String(se.w) : "")} onClick={(e) => e.stopPropagation()}
                                                     onChange={(e) => setLoadDrafts((p) => ({ ...p, [wKey]: e.target.value }))}
                                                     onBlur={(e) => commitLoad(lk, si, "w", e.target.value, count)}
                                                     style={{ fontFamily: FONT_MONO, borderColor: BORDER, background: BG }}
                                                     className="w-11 text-center text-xs px-1 py-1 rounded-md border" />
                                              <input type="text" inputMode="numeric" aria-label={`${task.name} set ${si + 1} reps`}
                                                     placeholder={le?.r != null ? String(le.r) : "reps"}
                                                     value={loadDrafts[rKey] ?? (se?.r != null ? String(se.r) : "")} onClick={(e) => e.stopPropagation()}
                                                     onChange={(e) => setLoadDrafts((p) => ({ ...p, [rKey]: e.target.value }))}
                                                     onBlur={(e) => commitLoad(lk, si, "r", e.target.value, count)}
                                                     style={{ fontFamily: FONT_MONO, borderColor: BORDER, background: BG }}
                                                     className="w-10 text-center text-xs px-1 py-1 rounded-md border" />
                                            </div>
                                          </div>
                                        );
                                      })}
                                    </div>}

                                    {task.pattern && (() => {
                                      // On a break the standard variants are the same kind of
                                      // movement, so none is offered: the client types their own.
                                      const opts = task.paused ? [] : variantsFor(task.pattern, {
                                        prescribedName: task.name,
                                        alsoToday: section.tasks.filter((t) => t.id !== task.id).map((t) => t.name),
                                        noGym: Boolean(section.noGym),
                                      });
                                      const open = swapOpen === task.id;
                                      const typed = swapFree[task.id] || "";
                                      const typing = open && typed.trim().length >= 2;
                                      const hits = typing ? suggestMovements(typed, swapNames, { exclude: [task.name] }) : [];
                                      if (swapped) {
                                        return (
                                          <div style={{ borderColor: BORDER }} className="pt-2 border-t space-y-1.5">
                                            <div className="flex items-center gap-2 flex-wrap">
                                              <span style={{ background: cat.color, color: ON_ACCENT }}
                                                    className="text-[11px] font-semibold px-2 py-1 rounded-lg flex items-center gap-1.5">
                                                <Repeat size={11} /> Doing: {sub.name}
                                              </span>
                                              <button onClick={(e) => { e.stopPropagation(); setSwap(task.id, "", null); setSwapOpen(null); }}
                                                      style={{ color: TEXT_SECONDARY }} className="text-[11px] font-semibold">
                                                Back to prescribed
                                              </button>
                                            </div>
                                            <div className="flex gap-1 flex-wrap items-center">
                                              <span style={{ color: TEXT_MUTED }} className="text-[10px]">Why? (optional)</span>
                                              {["equipment", "pain", "time", "fatigue", "other"].map((rsn) => (
                                                <button key={rsn} onClick={(e) => { e.stopPropagation(); setSwapReason(task.id, rsn); }}
                                                        style={{
                                                          background: sub.reason === rsn ? cat.color : "transparent",
                                                          color: sub.reason === rsn ? ON_ACCENT : TEXT_SECONDARY,
                                                          borderColor: sub.reason === rsn ? cat.color : BORDER,
                                                        }}
                                                        className="text-[10px] font-semibold px-2 py-0.5 rounded-lg border capitalize">
                                                  {rsn}
                                                </button>
                                              ))}
                                            </div>
                                          </div>
                                        );
                                      }
                                      return (
                                        <div style={{ borderColor: BORDER }} className="pt-2 border-t">
                                          {!open ? (
                                            <button onClick={(e) => { e.stopPropagation(); setSwapOpen(task.id); }}
                                                    style={{ color: TEXT_SECONDARY, borderColor: BORDER }}
                                                    className="text-[11px] font-semibold flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border">
                                              <Repeat size={12} /> {task.paused ? "Choose a replacement" : "Swap exercise"}
                                            </button>
                                          ) : (
                                            <div className="space-y-1.5" onClick={(e) => e.stopPropagation()}>
                                              <div className="flex items-center justify-between">
                                                <span style={{ color: TEXT_MUTED }} className="text-[10px] uppercase tracking-wide">
                                                  Swap to
                                                </span>
                                                <button onClick={() => setSwapOpen(null)} style={{ color: TEXT_SECONDARY }}
                                                        className="text-[11px] font-semibold">Cancel</button>
                                              </div>
                                              {/* While typing, the matching known names take the place of the
                                                  standard list, above the box where the keyboard cannot cover them. */}
                                              {typing && hits.map((h) => (
                                                <button key={h.name} data-swap-hit=""
                                                        onClick={() => {
                                                          setSwap(task.id, h.name, null);
                                                          setSwapFree((p) => ({ ...p, [task.id]: "" }));
                                                          setSwapOpen(null);
                                                        }}
                                                        style={{ borderColor: cat.color, color: TEXT_PRIMARY }}
                                                        className="w-full text-left text-[11px] px-2.5 py-1.5 rounded-lg border flex items-center justify-between">
                                                  <span>{h.name}</span>
                                                  <span style={{ color: TEXT_MUTED }} className="text-[10px]">{lastDoneLabel(h.last, viewedDate)}</span>
                                                </button>
                                              ))}
                                              {typing && hits.length === 0 && (
                                                <p style={{ color: TEXT_MUTED }} className="text-[11px]">
                                                  {slugify(canonicalName(typed, swapNames)) === slugify(task.name)
                                                    ? "That is the prescribed exercise."
                                                    : 'No match. "Use" saves it as a new exercise with its own history.'}
                                                </p>
                                              )}
                                              {!typing && opts.length === 0 && (
                                                <p style={{ color: TEXT_MUTED }} className="text-[11px]">
                                                  {task.paused ? "Type what you do instead." : "No alternatives available for this session."}
                                                </p>
                                              )}
                                              {!typing && opts.map((v) => (
                                                <button key={v.name}
                                                        onClick={() => { setSwap(task.id, v.name, null); setSwapOpen(null); }}
                                                        style={{ borderColor: BORDER, color: TEXT_PRIMARY }}
                                                        className="w-full text-left text-[11px] px-2.5 py-1.5 rounded-lg border flex items-center justify-between">
                                                  <span>{v.name}</span>
                                                  <span style={{ color: TEXT_MUTED }} className="text-[10px]">{v.equip}</span>
                                                </button>
                                              ))}
                                              <div className="flex gap-1.5">
                                                <input type="text" value={typed}
                                                       onChange={(e) => setSwapFree((p) => ({ ...p, [task.id]: e.target.value }))}
                                                       placeholder="Something else…"
                                                       style={{ color: TEXT_PRIMARY, borderColor: BORDER, background: BG }}
                                                       className="flex-1 min-w-0 text-[11px] px-2.5 py-1.5 rounded-lg border" />
                                                <button onClick={() => {
                                                          const t = canonicalName(typed, swapNames);
                                                          if (!t) return;
                                                          setSwap(task.id, t, null);
                                                          setSwapFree((p) => ({ ...p, [task.id]: "" }));
                                                          setSwapOpen(null);
                                                        }}
                                                        style={{ background: cat.color, color: ON_ACCENT }}
                                                        className="shrink-0 text-[11px] font-semibold px-3 rounded-lg">Use</button>
                                              </div>
                                            </div>
                                          )}
                                        </div>
                                      );
                                    })()}

                                    {!held && task.altName && (
                                      <button onClick={(e) => { e.stopPropagation(); toggleAlt(task.id, task.altName); }}
                                              style={{ color: isSub ? ON_ACCENT : cat.color, background: isSub ? cat.color : "transparent", borderColor: cat.color }}
                                              className="text-[11px] font-semibold flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border">
                                        <Repeat size={12} />
                                        {isSub ? `Doing: ${task.altName} — switch back` : `Easier option: ${task.altName}`}
                                      </button>
                                    )}
                                    {!held && task.altVideo && (
                                      <a href={task.altVideo} target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()}
                                         style={{ color: TEXT_SECONDARY }} className="text-[11px] flex items-center gap-1">
                                        Watch the easier option <ExternalLink size={10} />
                                      </a>
                                    )}

                                    <div style={{ borderColor: BORDER }} className="pt-2 border-t">
                                      {editingNote === task.id ? (
                                        <div onClick={(e) => e.stopPropagation()}>
                                          <input type="text" value={exNoteDrafts[task.id] ?? ""}
                                                 onChange={(e) => setExNoteDrafts((p) => ({ ...p, [task.id]: e.target.value }))}
                                                 onBlur={(e) => commitExNote(task.id, e.target.value)}
                                                 placeholder="e.g. try 10 kg next time"
                                                 style={{ borderColor: BORDER, background: BG }}
                                                 className="w-full text-xs px-2.5 py-1.5 rounded-lg border" />
                                          <button onClick={() => setEditingNote(null)} style={{ color: TEXT_SECONDARY }}
                                                  className="text-[11px] font-semibold mt-1.5">Done</button>
                                        </div>
                                      ) : (
                                        <button onClick={(e) => { e.stopPropagation(); setEditingNote(task.id); setExNoteDrafts((p) => ({ ...p, [task.id]: rec?.exNotes?.[task.id] || "" })); }}
                                                style={{ color: TEXT_SECONDARY }} className="text-[11px] font-semibold">
                                          📌 {rec?.exNotes?.[task.id] ? "Edit note" : "Note for next time"}
                                        </button>
                                      )}
                                    </div>
                                  </>
                                );
                              })()}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}

          {view === "today" && dayMatches.recorded.length > 0 && (
            <div style={{ background: CARD, borderColor: BORDER }} className="rounded-2xl border overflow-hidden">
              <div style={{ borderLeftColor: CATS.activity.color }} className="border-l-4 px-4 py-3">
                <div className="flex items-center gap-2">
                  <Flame size={15} style={{ color: CATS.activity.color }} className="shrink-0" />
                  <h2 style={{ fontFamily: FONT_DISPLAY }} className="text-sm font-semibold">Recorded</h2>
                </div>
                <p style={{ color: TEXT_MUTED }} className="text-[12px] mt-1">
                  Your watch recorded these. Nothing counts until you confirm it.
                </p>
                <div className="space-y-2 mt-2">
                  {dayMatches.recorded.map((w) => (
                    <WorkoutOffer key={`${w.vendor}:${w.vendor_session_id}`} label={recordedLabel(w, viewedProgram)}
                                  text={workoutSummary(w, viewedProgram)} color={CATS.activity.color}
                                  onConfirm={() => confirmExtraWorkout(viewedDate, w, viewedProgram)}
                                  onDismiss={() => dismissWorkout(viewedDate, w)} />
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ------------------------------ Calendar ------------------------------ */}
      {view === "calendar" && (
        <CalendarView
          {...{ calYear, calMonth, setCalYear, setCalMonth, calSelected, setCalSelected, overrides,
                todayKey, today, moveSource, setMoveSource, swapBlock, setBlock, resetBlock,
                editingBlock, setEditingBlock, addActivity, removeActivity, log, workouts: wearables.workouts,
                hrMax: settings.hrMax, watchZonesFor, confirmPlannedWorkout, confirmExtraWorkout, dismissWorkout, recordSession,
                breakOn,
                setSkip, setWeekDeload, programForDate }}
        />
      )}

      {/* ------------------------------- Progress ----------------------------- */}
      {view === "history" && (
        <div className="px-4 max-w-md mx-auto space-y-3">
          {historyRows.length === 0 && !recovery ? (
            <>
              <div style={{ background: CARD, borderColor: BORDER }} className="rounded-2xl border p-6 text-center">
                <CalendarDays size={22} style={{ color: TEXT_MUTED }} className="mx-auto mb-2" />
                <p className="text-sm font-medium">Nothing here yet</p>
                <p style={{ color: TEXT_MUTED }} className="text-xs mt-1">
                  Tick off today and come back — your trends build up day by day.
                </p>
              </div>
              {reviewSection}
            </>
          ) : (
            <>
              <div className="grid grid-cols-3 gap-2">
                {[[historyRows.length, "Days logged"], [`${Math.round(avgPct * 100)}%`, "Avg · 30d"], [streak, "Streak"]].map(([v, l]) => (
                  <div key={l} style={{ background: CARD, borderColor: BORDER }} className="rounded-xl border p-3 text-center">
                    <p style={{ fontFamily: FONT_MONO }} className="text-lg font-semibold">{v}</p>
                    <p style={{ color: TEXT_MUTED }} className="text-[10px] mt-0.5 uppercase tracking-wide">{l}</p>
                  </div>
                ))}
              </div>

              {recovery && (
                <div style={{ background: CARD, borderColor: BORDER }} className="rounded-2xl border p-4">
                  <div className="flex items-center justify-between gap-2 mb-2">
                    <h2 style={{ fontFamily: FONT_DISPLAY }} className="text-sm font-semibold">Recovery</h2>
                    <span style={{ color: TEXT_MUTED, fontFamily: FONT_MONO }} className="text-[10px]">
                      {recovery.latest ? recovery.latest.day.slice(5) : ""}
                    </span>
                  </div>
                  <div className="grid grid-cols-4 gap-2">
                    {[[fmtSleep(recovery.latest?.sleep_minutes), "Sleep"],
                      [fmtNum(recovery.latest?.readiness), "Readiness"],
                      [fmtNum(recovery.latest?.resting_hr), "Rest HR"],
                      [fmtNum(recovery.latest?.hrv), "HRV"]].map(([v, l]) => (
                      <div key={l} className="text-center">
                        <p style={{ fontFamily: FONT_MONO }} className="text-sm font-semibold">{v}</p>
                        <p style={{ color: TEXT_MUTED }} className="text-[10px] mt-0.5 uppercase tracking-wide">{l}</p>
                      </div>
                    ))}
                  </div>
                  {recovery.series.some((p) => p.readiness != null || p.sleepH != null) && (
                    <div style={{ width: "100%", height: 120 }} className="mt-3">
                      <ResponsiveContainer>
                        <LineChart data={recovery.series} margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
                          <CartesianGrid stroke={BORDER} strokeDasharray="3 3" vertical={false} />
                          <XAxis dataKey="label" tick={{ fill: TEXT_MUTED, fontSize: 10 }} axisLine={{ stroke: BORDER }} tickLine={false} interval="preserveStartEnd" />
                          <YAxis yAxisId="l" tickFormatter={fmtTick} domain={[0, 100]} tick={{ fill: TEXT_MUTED, fontSize: 10 }} axisLine={false} tickLine={false} width={34} />
                          <YAxis yAxisId="r" orientation="right" hide domain={[0, 12]} />
                          <Tooltip contentStyle={{ background: CARD, border: `1px solid ${BORDER}`, borderRadius: 8, fontFamily: FONT_MONO, fontSize: 11 }}
                                   formatter={(v, name) => [name === "Sleep" ? `${v} h` : v, name]} />
                          <Line yAxisId="l" type="monotone" dataKey="readiness" name="Readiness" stroke={ACCENT} strokeWidth={2} dot={false} connectNulls />
                          <Line yAxisId="r" type="monotone" dataKey="sleepH" name="Sleep" stroke={TEXT_SECONDARY} strokeWidth={2} dot={false} connectNulls />
                        </LineChart>
                      </ResponsiveContainer>
                    </div>
                  )}
                  <p style={{ color: TEXT_MUTED }} className="text-[11px] mt-2">
                    7-day: {fmtSleep(recovery.avg7.sleep)} sleep · readiness {fmtNum(recovery.avg7.readiness)} · resting
                    HR {fmtNum(recovery.avg7.rhr)}
                    {recovery.sessions30 > 0
                      ? ` · ${recovery.sessions30} recorded session${recovery.sessions30 === 1 ? "" : "s"} in 30 days`
                      : ""}
                    . Nights your device did not record stay blank rather than counting as zero.
                  </p>
                </div>
              )}

              {reviewSection}

              {garminCharts.battery.length > 0 && <BatteryCard data={garminCharts.battery} />}
              {garminCharts.vo2.length > 0 && <Vo2Card data={garminCharts.vo2} targets={garminCharts.vo2Targets} />}
              {garminCharts.zoneWeeks.length > 0 && <ZoneMinutesCard data={garminCharts.zoneWeeks} zones={garminCharts.zones} />}

              {trackedCharts.map((c) => (
                <ChartCard key={c.id} {...c} />
              ))}

              {(
                <div style={{ background: CARD, borderColor: BORDER }} className="rounded-2xl border p-4">
                  <div className="flex items-center justify-between gap-2 mb-3">
                    <h2 style={{ fontFamily: FONT_DISPLAY }} className="text-sm font-semibold">Getting stronger</h2>
                    {exercisesWithHistory.length > 0 && <select value={selectedExerciseId || ""} onChange={(e) => setSelectedExerciseId(e.target.value)}
                            style={{ background: BG, borderColor: BORDER, color: TEXT_PRIMARY }}
                            className="text-[11px] px-2 py-1 rounded-lg border max-w-[150px]">
                      {exercisesWithHistory.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
                    </select>}
                  </div>
                  {strengthChart.data.length > 1 ? (<>
                    <div style={{ width: "100%", height: 150 }}>
                      <ResponsiveContainer>
                        <LineChart data={strengthChart.data} margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
                          <CartesianGrid stroke={BORDER} strokeDasharray="3 3" vertical={false} />
                          <XAxis dataKey="label" tick={{ fill: TEXT_MUTED, fontSize: 10 }} axisLine={{ stroke: BORDER }} tickLine={false} interval="preserveStartEnd" />
                          <YAxis tickFormatter={fmtTick} allowDecimals={false} domain={["dataMin - 2", "dataMax + 2"]} tick={{ fill: TEXT_MUTED, fontSize: 10 }} axisLine={false} tickLine={false} width={34} />
                          <Tooltip contentStyle={{ background: CARD, border: `1px solid ${BORDER}`, borderRadius: 8, fontFamily: FONT_MONO, fontSize: 11 }}
                                   formatter={(v, _n, item) => (strengthChart.mode === "reps"
                                     ? [`${v} in ${item.payload.sets} set${item.payload.sets === 1 ? "" : "s"}, best set ${item.payload.best}`, "Reps"]
                                     : [`${v} kg`, "Heaviest set"])} />
                          <Line type="monotone" dataKey={strengthChart.mode === "reps" ? "totalReps" : "maxWeight"} stroke={ACCENT} strokeWidth={2.5} dot={{ r: 2, fill: ACCENT }} />
                        </LineChart>
                      </ResponsiveContainer>
                    </div>
                    <p style={{ color: TEXT_MUTED }} className="text-[11px] mt-2">
                      {strengthChart.mode === "reps"
                        ? `All reps in the session, done without added weight. Latest: ${strengthChart.latest.totalReps} reps in ${strengthChart.latest.sets} set${strengthChart.latest.sets === 1 ? "" : "s"}, best set ${strengthChart.latest.best}.`
                        : "Heaviest set of each session, in kg."}
                    </p>
                  </>) : (
                    <p style={{ color: TEXT_MUTED }} className="text-xs">
                      {exercisesWithHistory.length === 0
                        ? "Type the weight and reps into each set while you train, and your progress appears here — one line per exercise."
                        : "Log this exercise on two sessions and a trend appears here."}
                    </p>
                  )}
                </div>
              )}

              {completionSeries.length > 0 && (
                <div style={{ background: CARD, borderColor: BORDER }} className="rounded-2xl border p-4">
                  <h2 style={{ fontFamily: FONT_DISPLAY }} className="text-sm font-semibold mb-3">Consistency</h2>
                  <div style={{ width: "100%", height: 140 }}>
                    <ResponsiveContainer>
                      <LineChart data={completionSeries} margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
                        <CartesianGrid stroke={BORDER} strokeDasharray="3 3" vertical={false} />
                        <XAxis dataKey="label" tick={{ fill: TEXT_MUTED, fontSize: 10 }} axisLine={{ stroke: BORDER }} tickLine={false} interval="preserveStartEnd" />
                        <YAxis tickFormatter={fmtTick} domain={[0, 100]} tick={{ fill: TEXT_MUTED, fontSize: 10 }} axisLine={false} tickLine={false} width={34} />
                        <Tooltip contentStyle={{ background: CARD, border: `1px solid ${BORDER}`, borderRadius: 8, fontFamily: FONT_MONO, fontSize: 11 }}
                                 formatter={(v) => [`${v}%`, "Complete"]} />
                        <Line type="monotone" dataKey="pct" stroke={ACCENT_2} strokeWidth={2.5} dot={false} />
                      </LineChart>
                    </ResponsiveContainer>
                  </div>
                </div>
              )}

              <div style={{ background: CARD, borderColor: BORDER }} className="rounded-2xl border p-4">
                <h2 style={{ fontFamily: FONT_DISPLAY }} className="text-sm font-semibold mb-3">Last 12 weeks</h2>
                <div className="flex gap-1 overflow-x-auto pb-1">
                  {heatmap.map((week, wi) => (
                    <div key={wi} className="flex flex-col gap-1">
                      {week.map((cell) => (
                        <div key={cell.date} title={`${cell.date}${cell.pct === null ? "" : ` · ${Math.round(cell.pct * 100)}%`}`}
                             style={{ width: 10, height: 10, borderRadius: 2,
                                      background: cell.pct === null ? "transparent" : `rgba(${HEAT_RGB}, ${0.15 + cell.pct * 0.75})`,
                                      border: `1px solid ${cell.pct === null ? BORDER : "transparent"}` }} />
                      ))}
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {/* ------------------------------- Program ------------------------------ */}
      {view === "program" && (
        Array.isArray(PROGRAM.programView) && PROGRAM.programView.length
          ? <GeneratedProgramView program={PROGRAM} Section={Section} ExerciseList={ExerciseList} theme={activeTheme} />
          : <ProgramView Section={Section} ExerciseList={ExerciseList} theme={activeTheme} />
      )}
    </div>
  );
}

/* ------------------------------ Sub-components ---------------------------- */

// Axis numbers, as in Coach: at most one decimal. An axis that starts at "lowest
// value minus 1" would otherwise read 84.17500000000001.
const fmtTick = (v) => +Number(v).toFixed(1);

function ChartCard({ title, note, data, color, domain, unit, kind, totalWindow, reference, referenceLabel, hideValue }) {
  const { BG, CARD, BORDER, TEXT_PRIMARY, TEXT_SECONDARY, TEXT_MUTED, ACCENT, ACCENT_2,
          HEAT_RGB, FONT_DISPLAY, FONT_BODY, FONT_MONO, FONT_IMPORT, CATS, OK_COLOR,
          ON_ACCENT, KNOB, TINT, BADGE } = useTheme();
  const latest = data[data.length - 1];
  const isTotal = kind === "total";
  const lineKey = isTotal ? "total" : "avg";
  // The axis always reaches the dashed line; before, a low week hid it.
  const axisDomain = isTotal ? [0, (max) => Math.max(max, reference ?? 0) + 2] : domain;
  return (
    <div style={{ background: CARD, borderColor: BORDER }} className="rounded-2xl border p-4">
      <div className="flex items-center justify-between mb-3 gap-2">
        <h2 style={{ fontFamily: FONT_DISPLAY }} className="text-sm font-semibold">{title}</h2>
        {latest && (
          <span style={{ fontFamily: FONT_MONO, color: TEXT_SECONDARY }} className="text-xs shrink-0">
            {isTotal
              ? `${latest.total}${unit} · last ${totalWindow} days`
              : hideValue
              ? `${latest.avg}${unit}`
              : `${latest.value}${unit} · ${latest.avg} avg`}
          </span>
        )}
      </div>
      <div style={{ width: "100%", height: 150 }}>
        <ResponsiveContainer>
          <LineChart data={data} margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
            <CartesianGrid stroke={BORDER} strokeDasharray="3 3" vertical={false} />
            <XAxis dataKey="label" tick={{ fill: TEXT_MUTED, fontSize: 10 }} axisLine={{ stroke: BORDER }} tickLine={false} interval="preserveStartEnd" />
            <YAxis tickFormatter={fmtTick} allowDecimals={false} domain={axisDomain} tick={{ fill: TEXT_MUTED, fontSize: 10 }} axisLine={false} tickLine={false} width={34} />
            <Tooltip contentStyle={{ background: CARD, border: `1px solid ${BORDER}`, borderRadius: 8, fontFamily: FONT_MONO, fontSize: 11 }} />
            {reference != null && (
              <ReferenceLine y={reference} stroke={TEXT_MUTED} strokeDasharray="4 3" strokeWidth={1} />
            )}
            {!hideValue && (
              <Line type="monotone" dataKey="value" stroke={TEXT_MUTED} strokeWidth={1.5} dot={{ r: 2, fill: TEXT_MUTED }} />
            )}
            <Line type="monotone" dataKey={lineKey} stroke={color} strokeWidth={2.5} dot={false} />
          </LineChart>
        </ResponsiveContainer>
      </div>
      <p style={{ color: TEXT_MUTED }} className="text-[11px] mt-2">{note}</p>
      {referenceLabel && (
        <p style={{ color: TEXT_MUTED }} className="text-[11px] mt-1">Dashed line: {referenceLabel}</p>
      )}
    </div>
  );
}

/* ----------------------------- Garmin's charts ---------------------------- */

const NO_GARMIN = { on: false, vo2: [], days: [], zones: [], workouts: [] };
const NO_FOOD = [];
const NO_REVIEWS = [];

function GarminCard({ title, value, legend, note, height = 150, children }) {
  const { CARD, BORDER, TEXT_SECONDARY, TEXT_MUTED, FONT_DISPLAY, FONT_MONO } = useTheme();
  return (
    <div style={{ background: CARD, borderColor: BORDER }} className="rounded-2xl border p-4">
      <div className="flex items-center justify-between mb-2 gap-2">
        <h2 style={{ fontFamily: FONT_DISPLAY }} className="text-sm font-semibold">{title}</h2>
        {value && <span style={{ fontFamily: FONT_MONO, color: TEXT_SECONDARY }} className="text-xs shrink-0">{value}</span>}
      </div>
      {legend && (
        <div className="flex flex-wrap gap-x-3 gap-y-1 mb-2">
          {legend.map((l) => (
            <span key={l.text} style={{ color: TEXT_SECONDARY }} className="flex items-center gap-1.5 text-[11px]">
              <span style={{ background: l.color, opacity: l.opacity ?? 1, width: l.line ? 12 : 8, height: l.line ? 2 : 8, borderRadius: 2 }} />
              {l.text}
            </span>
          ))}
        </div>
      )}
      <div style={{ width: "100%", height }}>
        <ResponsiveContainer>{children}</ResponsiveContainer>
      </div>
      <p style={{ color: TEXT_MUTED }} className="text-[11px] mt-2">{note}</p>
    </div>
  );
}

function BatteryCard({ data }) {
  const { CARD, BORDER, TEXT_MUTED, ACCENT, ACCENT_2, FONT_MONO } = useTheme();
  const tick = { fill: TEXT_MUTED, fontSize: 10 };
  const last = data.filter((d) => d.battery).pop();
  return (
    <GarminCard title="Body Battery and readiness" value={`${last.label} · ${last.low}–${last.high}`}
                legend={[{ text: "Body Battery, low to high (Garmin)", color: ACCENT_2, opacity: 0.55 }, { text: "Readiness (Oura)", color: ACCENT, line: true }]}
                note="Two devices, two views of the same recovery. The bar runs from the day's lowest to its highest charge; today's is still moving. When both are low, take it easier.">
      <ComposedChart data={data} margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
        <CartesianGrid stroke={BORDER} strokeDasharray="3 3" vertical={false} />
        <XAxis dataKey="label" tick={tick} axisLine={{ stroke: BORDER }} tickLine={false} interval="preserveStartEnd" />
        <YAxis domain={[0, 100]} ticks={[0, 25, 50, 75, 100]} tick={tick} axisLine={false} tickLine={false} width={28} />
        <Tooltip cursor={{ fill: BORDER, opacity: 0.4 }}
                 contentStyle={{ background: CARD, border: `1px solid ${BORDER}`, borderRadius: 8, fontFamily: FONT_MONO, fontSize: 11 }}
                 formatter={(v, name) => [Array.isArray(v) ? `${v[0]}–${v[1]}` : v, name]} />
        <Bar dataKey="battery" name="Body Battery" fill={ACCENT_2} fillOpacity={0.55} radius={4} maxBarSize={data.length > 14 ? 6 : 12} isAnimationActive={false} />
        <Line type="monotone" dataKey="readiness" name="Readiness" stroke={ACCENT} strokeWidth={2}
              dot={data.length > 14 ? false : { r: 2.5, fill: ACCENT, stroke: CARD, strokeWidth: 1 }} connectNulls isAnimationActive={false} />
      </ComposedChart>
    </GarminCard>
  );
}

function Vo2Card({ data, targets }) {
  const { CARD, BORDER, TEXT_SECONDARY, TEXT_MUTED, ACCENT, FONT_MONO } = useTheme();
  const tick = { fill: TEXT_MUTED, fontSize: 10 };
  const last = data[data.length - 1];
  const lastTyped = data.filter((d) => d.from === "log").pop();
  const all = [...data.map((d) => d.value), ...targets.map((t) => t.value)];
  const lo = Math.floor(Math.min(...all)) - 1, hi = Math.ceil(Math.max(...all)) + 1;
  const day = (t) => new Date(t).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
  return (
    <GarminCard title="VO2max" value={`${last.value} mL/kg/min`} height={170}
                note={`Read from Garmin, which works it out from your recorded sessions.${lastTyped ? ` Up to ${lastTyped.label} the values are the ones you typed in.` : ""}${targets.length ? " Dashed lines are your targets." : ""}`}>
      <LineChart data={data} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
        <CartesianGrid stroke={BORDER} strokeDasharray="3 3" vertical={false} />
        <XAxis dataKey="t" type="number" scale="time" domain={["dataMin", "dataMax"]} tickFormatter={day}
               tick={tick} axisLine={{ stroke: BORDER }} tickLine={false} interval="preserveStartEnd" minTickGap={24} />
        <YAxis domain={[lo, hi]} allowDecimals={false} tick={tick} axisLine={false} tickLine={false} width={28} />
        <Tooltip contentStyle={{ background: CARD, border: `1px solid ${BORDER}`, borderRadius: 8, fontFamily: FONT_MONO, fontSize: 11 }}
                 labelFormatter={day}
                 formatter={(v, name, item) => [v, item?.payload?.from === "log" ? "VO2max, typed in" : "VO2max, Garmin"]} />
        {targets.map((t) => (
          <ReferenceLine key={t.value} y={t.value} stroke={TEXT_MUTED} strokeDasharray="4 3" strokeWidth={1}
                         label={{ value: `${t.value} · ${t.label}`, position: "insideTopLeft", fill: TEXT_SECONDARY, fontSize: 10 }} />
        ))}
        <Line type="linear" dataKey="value" name="VO2max" stroke={ACCENT} strokeWidth={2}
              dot={{ r: data.length > 14 ? 2 : 3.5, fill: ACCENT, stroke: CARD, strokeWidth: data.length > 14 ? 0 : 1.5 }} isAnimationActive={false} />
      </LineChart>
    </GarminCard>
  );
}

// One hue, light to strong: the zones are steps of one thing, not five things.
const ZONE_STEPS = [["Z1", 0.2], ["Z2", 0.4], ["Z3", 0.6], ["Z4", 0.8], ["Z5", 1]];

function ZoneMinutesCard({ data, zones }) {
  const { CARD, BORDER, TEXT_MUTED, ACCENT, FONT_MONO } = useTheme();
  const tick = { fill: TEXT_MUTED, fontSize: 10 };
  const last = data[data.length - 1];
  const range = (z) => (zones?.[z] ? ` ${zones[z].lo}${zones[z].hi ? `–${zones[z].hi}` : "+"}` : "");
  return (
    <GarminCard title="Minutes per HR zone" value={`${fmtMin(last.total)} this week`}
                legend={ZONE_STEPS.map(([z, o]) => ({ text: z + range(z), color: ACCENT, opacity: o }))}
                note={`Cardio recorded on your Garmin, week by week from Monday; strength and yoga are left out. The limits${zones ? " above are in bpm and" : ""} come from Garmin and change by themselves as you get fitter.`}>
      <BarChart data={data} margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
        <CartesianGrid stroke={BORDER} strokeDasharray="3 3" vertical={false} />
        <XAxis dataKey="label" tick={tick} axisLine={{ stroke: BORDER }} tickLine={false} interval="preserveStartEnd" />
        <YAxis allowDecimals={false} tick={tick} axisLine={false} tickLine={false} width={28} />
        <Tooltip cursor={{ fill: BORDER, opacity: 0.4 }}
                 contentStyle={{ background: CARD, border: `1px solid ${BORDER}`, borderRadius: 8, fontFamily: FONT_MONO, fontSize: 11 }}
                 labelFormatter={(l) => `Week from ${l}`} formatter={(v, name) => [`${v} min`, name]} />
        {ZONE_STEPS.map(([z, o]) => (
          <Bar key={z} dataKey={z} name={z} stackId="z" fill={ACCENT} fillOpacity={o} stroke={CARD} strokeWidth={1}
               maxBarSize={28} isAnimationActive={false} />
        ))}
      </BarChart>
    </GarminCard>
  );
}

function getMonthMatrix(year, month) {
  const first = new Date(year, month, 1);
  const days = new Date(year, month + 1, 0).getDate();
  const offset = (first.getDay() + 6) % 7;
  const weeks = [];
  const cursor = new Date(year, month, 1 - offset);
  for (let w = 0; w < Math.ceil((offset + days) / 7); w++) {
    const week = [];
    for (let d = 0; d < 7; d++) { week.push(new Date(cursor)); cursor.setDate(cursor.getDate() + 1); }
    weeks.push(week);
  }
  return weeks;
}

function CalendarView(p) {
  const { BG, CARD, BORDER, TEXT_PRIMARY, TEXT_SECONDARY, TEXT_MUTED, ACCENT, ACCENT_2,
          HEAT_RGB, FONT_DISPLAY, FONT_BODY, FONT_MONO, FONT_IMPORT, CATS, OK_COLOR,
          ON_ACCENT, KNOB, TINT, BADGE } = useTheme();
  const weeks = useMemo(() => getMonthMatrix(p.calYear, p.calMonth), [p.calYear, p.calMonth]);
  // The selected day resolves to the programme in force on that day. Memoised
  // inside the resolver, so calling it per render costs nothing.
  const selProgram = p.programForDate(p.calSelected);
  const selInfo = useMemo(() => resolveSchedule(p.calSelected, "auto", p.overrides, p.programForDate), [p.calSelected, p.overrides]);
  // Which of the day's sessions and exercises are on a break: the same sections
  // Today builds, so the two can never disagree.
  const selPaused = useMemo(() => {
    const phase = p.breakOn(p.calSelected).phase;
    if (phase === "none") return {};
    const secs = buildSections(p.calSelected,
      { weekType: "auto", overrides: p.overrides, record: p.log[dateKey(p.calSelected)], breakPhase: phase }, p.programForDate);
    return Object.fromEntries(secs.map((s) => [s.key, { all: Boolean(s.paused), ids: s.tasks.filter((t) => t.paused).map((t) => t.id) }]));
  }, [p.calSelected, p.overrides, p.log, p.breakOn]);
  const block = selInfo.slots.strength ? blocksFor(selProgram, "strength")[selInfo.slots.strength] || null : null;
  const monthLabel = new Date(p.calYear, p.calMonth, 1).toLocaleDateString(undefined, { month: "long", year: "numeric" });

  // A slot with nothing to pick (its only option is "None") has no use in the
  // legend or the day panel, unless a day actually has a session in it - then
  // it shows, so history stays visible. Slots are added to a programme by the
  // coach before blocks exist for them.
  const selectable = slotHasChoices;
  const slotsInMonth = useMemo(() => {
    const seen = new Set();
    for (const week of weeks) for (const d of week) {
      const info = resolveSchedule(d, "auto", p.overrides, p.programForDate);
      for (const [slot, v] of Object.entries(info.scheduled)) if (v) seen.add(slot);
    }
    return seen;
  }, [weeks, p.overrides]);

  // Extra activity form. The type picker is the coach's cardioTypes plus Other;
  // with none defined it is Other only and the form is the old free-text box
  // plus the optional numbers.
  const cardioTypes = Array.isArray(selProgram.cardioTypes) ? selProgram.cardioTypes : [];
  const emptyExtra = { typeId: "", name: "", dur: "", dist: "", hrAvg: "", hrMax: "" };
  const [extra, setExtra] = useState(emptyExtra);
  const setX = (k, v) => setExtra((e) => ({ ...e, [k]: v }));
  const selType = cardioTypes.find((t) => t.id === extra.typeId) || null;
  const submitExtra = () => {
    const name = selType ? selType.label : extra.name;
    const num = (raw, parse) => { const n = parse(raw); return n !== null && !isNaN(n) && n > 0 ? n : undefined; };
    p.addActivity(p.calSelected, {
      name,
      typeId: selType ? selType.id : null,
      durationMin: num(extra.dur, parseNumberInput),
      distanceKm: num(extra.dist, (r) => parseNumberInput(r)),
      hrAvg: num(extra.hrAvg, (r) => { const n = parseInt(r, 10); return isNaN(n) ? null : n; }),
      hrMax: num(extra.hrMax, (r) => { const n = parseInt(r, 10); return isNaN(n) ? null : n; }),
    });
    setExtra(emptyExtra);
  };
  const selMatches = splitMatches(p.calSelected, selInfo, p.workouts, selProgram, p.overrides);
  const selRec = (p.log || {})[dateKey(p.calSelected)];

  const go = (delta) => {
    let m = p.calMonth + delta, y = p.calYear;
    if (m < 0) { m = 11; y -= 1; } else if (m > 11) { m = 0; y += 1; }
    p.setCalMonth(m); p.setCalYear(y);
  };

  const pick = (d) => {
    p.setEditingBlock(null);
    setExtra(emptyExtra);
    if (p.moveSource) {
      if (dateKey(p.moveSource.date) !== dateKey(d)) p.swapBlock(p.moveSource.date, d, p.moveSource.slot);
      p.setMoveSource(null);
    }
    p.setCalSelected(d);
    p.setCalMonth(d.getMonth());
    p.setCalYear(d.getFullYear());
  };

  return (
    <div className="px-4 max-w-md mx-auto">
      <div className="flex items-center justify-between mb-3">
        <button onClick={() => go(-1)} aria-label="Previous month" style={{ borderColor: BORDER, color: TEXT_SECONDARY, background: CARD }} className="rounded-full border p-2">
          <ChevronLeft size={16} />
        </button>
        <div className="flex items-center gap-2">
          <h2 style={{ fontFamily: FONT_DISPLAY }} className="text-base font-semibold">{monthLabel}</h2>
          <button onClick={() => pick(p.today)} style={{ color: ACCENT }} className="text-[11px] font-semibold">Today</button>
        </div>
        <button onClick={() => go(1)} aria-label="Next month" style={{ borderColor: BORDER, color: TEXT_SECONDARY, background: CARD }} className="rounded-full border p-2">
          <ChevronRight size={16} />
        </button>
      </div>

      {p.moveSource && (
        <div style={{ background: TINT.soft, borderColor: ACCENT }} className="flex items-center justify-between gap-2 rounded-xl border px-3 py-2 mb-3">
          <p className="text-xs">Moving {slotMetaFor(PROGRAM, p.moveSource.slot).label.toLowerCase()} — tap the day to swap it with.</p>
          <button onClick={() => p.setMoveSource(null)} style={{ color: ACCENT }} className="text-xs font-semibold shrink-0">Cancel</button>
        </div>
      )}

      <div className="flex gap-1.5 mb-1">
        {PROGRAM.showDeloadToggle && <div className="w-7 shrink-0" />}
        <div className="grid grid-cols-7 gap-1.5 flex-1">
          {["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"].map((d) => (
            <div key={d} style={{ color: TEXT_MUTED }} className="text-center text-[10px] font-medium">{d}</div>
          ))}
        </div>
      </div>

      <div className="space-y-1.5">
        {weeks.map((week, wi) => {
          // The weekly deload toggle. It writes the flag to all 7 days; the
          // 4th-week wave only SUGGESTS one (dashed outline), it never turns
          // one on. Deloading answers how the last three weeks actually felt,
          // which a calendar cannot know.
          const weekMonday = week[0];
          const deloadOn = resolveSchedule(weekMonday, "auto", p.overrides, p.programForDate).deload === true;
          const suggested = suggestDeloadWeek(weekMonday, p.programForDate(weekMonday));
          return (
            <div key={wi} className="flex items-stretch gap-1.5">
              {PROGRAM.showDeloadToggle && (
                <button onClick={() => p.setWeekDeload(weekMonday, !deloadOn)}
                        aria-pressed={deloadOn}
                        aria-label={deloadOn ? "Turn off the gentler week" : "Turn on a gentler week"}
                        title={deloadOn ? "Gentler week on" : suggested ? "Usually your gentler week" : "Gentler week"}
                        style={{
                          background: deloadOn ? ACCENT : "transparent",
                          borderColor: deloadOn ? ACCENT : suggested ? ACCENT + "80" : BORDER,
                          borderStyle: suggested && !deloadOn ? "dashed" : "solid",
                          color: deloadOn ? ON_ACCENT : TEXT_MUTED,
                        }}
                        className="shrink-0 w-7 self-stretch rounded-md border flex items-center justify-center text-[10px] font-bold">
                  D
                </button>
              )}
              <div className="grid grid-cols-7 gap-1.5 flex-1">
                {week.map((d) => {
                  const inMonth = d.getMonth() === p.calMonth;
                  const isToday = dateKey(d) === p.todayKey;
                  const isSel = dateKey(d) === dateKey(p.calSelected);
                  const i = resolveSchedule(d, "auto", p.overrides, p.programForDate);
                  const dp = p.programForDate(d);
                  return (
                    <button key={dateKey(d)} onClick={() => pick(d)}
                            style={{ background: isSel ? TINT.selected : i.deload === true ? ACCENT + "14" : CARD,
                                     borderColor: isToday ? ACCENT : BORDER,
                                     borderWidth: isToday ? 2 : 1,
                                     borderStyle: plannedChanged(i) ? "dashed" : "solid",
                                     opacity: i.skip ? 0.55 : 1 }}
                            className="aspect-square rounded-lg border flex flex-col items-center justify-center gap-0.5">
                      <span style={{ fontFamily: FONT_MONO, color: inMonth ? TEXT_PRIMARY : TEXT_MUTED }} className="text-xs">{d.getDate()}</span>
                      <span className="flex gap-0.5 h-1.5">
                        {i.skip
                          ? <Ban size={9} style={{ color: CATS.check.color }} />
                          : <>
                              {dp.slots.map((sl) => i.slots[sl] && (
                                <span key={sl} style={{ background: slotMetaFor(dp, sl).color }} className="w-1.5 h-1.5 rounded-full" />
                              ))}
                              {i.activities.length > 0 && <span style={{ background: CATS.activity.color }} className="w-1.5 h-1.5 rounded-full" />}
                              {resolveTesting(d, p.overrides, p.programForDate).some((t) => t.due) && (
                                <span style={{ background: (CATS.testing || CATS.check).color }} className="w-1.5 h-1.5 rounded-full" />
                              )}
                            </>}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>

      <div className="flex items-center gap-3 mt-3 flex-wrap">
        {PROGRAM.slots.filter((sl) => selectable(PROGRAM, sl) || slotsInMonth.has(sl)).map((sl) => (
          <span key={sl} className="flex items-center gap-1.5 text-[11px]" style={{ color: TEXT_SECONDARY }}>
            <span style={{ background: slotMetaFor(PROGRAM, sl).color }} className="w-2 h-2 rounded-full" />{slotMetaFor(PROGRAM, sl).label}
          </span>
        ))}
        <span className="flex items-center gap-1.5 text-[11px]" style={{ color: TEXT_SECONDARY }}>
          <span style={{ background: CATS.activity.color }} className="w-2 h-2 rounded-full" />Activity
        </span>
        {PROGRAM.testing && (
          <span className="flex items-center gap-1.5 text-[11px]" style={{ color: TEXT_SECONDARY }}>
            <span style={{ background: (CATS.testing || CATS.check).color }} className="w-2 h-2 rounded-full" />Testing due
          </span>
        )}
      </div>

      <div style={{ background: CARD, borderColor: BORDER }} className="rounded-2xl border overflow-hidden mt-4">
        <div className="px-4 py-3">
          <h3 style={{ fontFamily: FONT_DISPLAY }} className="text-sm font-semibold">
            {p.calSelected.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" })}
          </h3>
          <div className="flex items-center gap-1.5 mt-2 flex-wrap">
            <span style={{ color: TEXT_MUTED }} className="text-[11px] mr-0.5">Skip day:</span>
            {SKIP_REASONS.map((r) => {
              const on = selInfo.skip === r.value;
              return (
                <button key={r.value} onClick={() => p.setSkip(p.calSelected, on ? null : r.value)}
                        aria-pressed={on}
                        style={{ background: on ? CATS.check.color : "transparent",
                                 color: on ? ON_ACCENT : TEXT_SECONDARY,
                                 borderColor: on ? CATS.check.color : BORDER }}
                        className="text-[11px] font-semibold px-2.5 py-1 rounded-lg border">
                  {r.label}
                </button>
              );
            })}
          </div>
          {selInfo.skip && (
            <p style={{ color: TEXT_MUTED }} className="text-[11px] mt-1.5">
              Training is cleared for this day and your streak pauses rather than breaks. Nothing is deleted —
              tap {selInfo.skipLabel} again and the day comes back exactly as it was.
            </p>
          )}
        </div>

        {selProgram.slots.filter((sl) => selectable(selProgram, sl) || selInfo.scheduled[sl] || selInfo.slots[sl]).map((slotName) => {
          const meta = slotMetaFor(selProgram, slotName);
          const value = selInfo.slots[slotName];
          const blk = value ? blocksFor(selProgram, slotName)[value] || null : null;
          const SlotIcon = (CATS[meta.cat || slotName] && CATS[meta.cat || slotName].Icon) || meta.Icon || Dumbbell;
          const isEditing = p.editingBlock === slotName;
          const isMovingThis = p.moveSource && p.moveSource.slot === slotName;
          return (
            <div key={slotName} style={{ borderColor: BORDER, borderLeftColor: meta.color }}
                 className="border-t border-l-4 px-4 py-3">
              <div className="flex items-center justify-between flex-wrap gap-y-1.5">
                <div className="flex items-center gap-2 min-w-0">
                  <SlotIcon size={14} style={{ color: meta.color }} className="shrink-0" />
                  <p style={{ fontFamily: FONT_DISPLAY }} className="text-xs font-semibold truncate">
                    {blk ? blk.label : `No ${meta.label.toLowerCase()}`}
                  </p>
                  {selPaused[slotName]?.all && <BreakBadge />}
                  {selInfo.moved[slotName] && (
                    <span style={{ background: BADGE.moved.tint, color: BADGE.moved.text, borderColor: BADGE.moved.border }}
                          className="text-[10px] px-1.5 py-0.5 rounded-full border font-medium shrink-0">Moved</span>
                  )}
                </div>
                <div className="flex items-center gap-2.5 shrink-0">
                  {value && (
                    <button onClick={() => p.setMoveSource(isMovingThis ? null : { date: p.calSelected, slot: slotName })}
                            style={{ color: meta.color }} className="text-[11px] font-semibold">
                      ⇄ {isMovingThis ? "Cancel" : "Move"}
                    </button>
                  )}
                  <button onClick={() => p.setEditingBlock(isEditing ? null : slotName)}
                          style={{ color: TEXT_SECONDARY }} className="text-[11px] font-semibold">
                    {value ? "Change" : "Add"}
                  </button>
                  {selInfo.moved[slotName] && (
                    <button onClick={() => p.resetBlock(p.calSelected, slotName)} style={{ color: TEXT_MUTED }}
                            className="text-[11px] font-semibold">Reset</button>
                  )}
                </div>
              </div>

              {isEditing && (
                <div className="flex gap-1.5 flex-wrap mt-2">
                  {slotOptionsFor(selProgram, slotName).map((opt) => (
                    <button key={String(opt.value)}
                            onClick={() => { p.setBlock(p.calSelected, slotName, opt.value); p.setEditingBlock(null); }}
                            style={{ background: value === opt.value ? meta.color : "transparent",
                                     color: value === opt.value ? ON_ACCENT : TEXT_SECONDARY,
                                     borderColor: value === opt.value ? meta.color : BORDER }}
                            className="text-[11px] font-semibold px-2.5 py-1 rounded-lg border">
                      {opt.label}
                    </button>
                  ))}
                </div>
              )}

              {blk && (
                <div className="space-y-1 mt-2">
                  {blk.exercises.map((e) => (
                    <div key={e.id} className="flex items-center justify-between gap-2">
                      <span className="text-xs flex-1">{e.name}</span>
                      {selPaused[slotName] && !selPaused[slotName].all && selPaused[slotName].ids.includes(e.id) && <BreakBadge />}
                      <span style={{ fontFamily: FONT_MONO, color: TEXT_MUTED }} className="text-[11px] shrink-0">{e.presc}</span>
                    </div>
                  ))}
                </div>
              )}

              <SessionLines sessions={selInfo.sessions} slot={slotName} color={meta.color} />
              {(selMatches.nonCardioOnPlan[slotName] || []).length > 0 && (
                <NonCardioOffers workouts={selMatches.nonCardioOnPlan[slotName]} program={selProgram} color={meta.color}
                                onAck={(w) => p.recordSession(p.calSelected, w, slotName, selInfo.slots[slotName], selProgram)} />
              )}
            </div>
          );
        })}

        {PROGRAM.testing && (
          <div style={{ borderColor: BORDER, borderLeftColor: (CATS.testing || CATS.check).color }}
               className="border-t border-l-4 px-4 py-3">
            <div className="flex items-center gap-2 mb-2">
              <CalendarDays size={14} style={{ color: (CATS.testing || CATS.check).color }} />
              <p style={{ fontFamily: FONT_DISPLAY }} className="text-xs font-semibold">Testing</p>
            </div>
            <div className="space-y-2">
              {resolveTesting(p.calSelected, p.overrides, p.programForDate).map((t) => (
                <div key={t.id} className="flex items-center justify-between gap-2">
                  <p style={{ color: t.due ? TEXT_PRIMARY : TEXT_MUTED }} className="text-xs">
                    {t.label}{t.due ? " — due" : ""}
                  </p>
                  <div className="flex items-center gap-2 shrink-0">
                    <button onClick={() => p.setBlock(p.calSelected, t.ovKey, !t.due)}
                            style={{ color: (CATS.testing || CATS.check).color }}
                            className="text-[11px] font-semibold">
                      {t.due ? "Not due" : "Mark due"}
                    </button>
                    {t.moved && (
                      <button onClick={() => p.resetBlock(p.calSelected, t.ovKey)}
                              style={{ color: TEXT_MUTED }} className="text-[11px] font-medium">Reset</button>
                    )}
                  </div>
                </div>
              ))}
            </div>
            <p style={{ color: TEXT_MUTED }} className="text-[11px] mt-2">
              Calculated automatically from your baseline date. To move a test, turn it off here and turn it on
              wherever you actually want it. Log the results from Today.
            </p>
          </div>
        )}

        {(Object.keys(selMatches.planned).length > 0 || selMatches.recorded.length > 0) && (
          <div style={{ borderColor: BORDER, borderLeftColor: CATS.activity.color }} className="border-t border-l-4 px-4 py-3">
            <div className="flex items-center gap-2 mb-1">
              <Flame size={14} style={{ color: CATS.activity.color }} />
              <p style={{ fontFamily: FONT_DISPLAY }} className="text-xs font-semibold">Recorded</p>
            </div>
            <p style={{ color: TEXT_MUTED }} className="text-[11px] mb-2">
              Your watch recorded these. Nothing counts until you confirm it.
            </p>
            <div className="space-y-2">
              {Object.entries(selMatches.planned).map(([slot, { workout: w, taskId, block }]) => {
                const mine = selRec?.numbers?.[taskId];
                const has = typeof mine === "number";
                return (
                  <WorkoutOffer key={`${w.vendor}:${w.vendor_session_id}`}
                                label={`Matches planned ${blocksFor(selProgram, slot)[selInfo.slots[slot]].label}`}
                                text={workoutSummary(w, selProgram)} color={CATS.activity.color}
                                confirmLabel={has ? "Keep mine" : "Confirm"}
                                onConfirm={() => p.confirmPlannedWorkout(p.calSelected, w, block)}
                                onDismiss={() => p.dismissWorkout(p.calSelected, w)} />
                );
              })}
              {selMatches.recorded.map((w) => (
                <WorkoutOffer key={`${w.vendor}:${w.vendor_session_id}`} label={recordedLabel(w, selProgram)}
                              text={workoutSummary(w, selProgram)} color={CATS.activity.color}
                              onConfirm={() => p.confirmExtraWorkout(p.calSelected, w, selProgram)}
                              onDismiss={() => p.dismissWorkout(p.calSelected, w)} />
              ))}
            </div>
          </div>
        )}

        <div style={{ borderColor: BORDER, borderLeftColor: CATS.activity.color }} className="border-t border-l-4 px-4 py-3">
          <div className="flex items-center gap-2 mb-2">
            <Flame size={14} style={{ color: CATS.activity.color }} />
            <p style={{ fontFamily: FONT_DISPLAY }} className="text-xs font-semibold">Extra activity</p>
          </div>
          {selInfo.activities.length > 0 && (
            <div className="space-y-1.5 mb-2">
              {selInfo.activities.map((a) => {
                const detail = extraDetail(a, p.hrMax, selProgram, p.watchZonesFor(p.calSelected));
                return (
                  <div key={a.id} className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <span className="text-xs">{a.name}</span>
                      {detail && <span style={{ fontFamily: FONT_MONO, color: TEXT_MUTED }} className="block text-[11px]">{detail}</span>}
                    </div>
                    <button onClick={() => p.removeActivity(p.calSelected, a.id)} aria-label={`Remove ${a.name}`} style={{ color: TEXT_MUTED }} className="shrink-0 p-1">
                      <X size={12} />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
          <div className="space-y-1.5">
            <select value={extra.typeId} onChange={(e) => setX("typeId", e.target.value)} aria-label="Activity type"
                    style={{ borderColor: BORDER, background: BG, color: TEXT_PRIMARY }}
                    className="w-full text-xs px-2.5 py-1.5 rounded-lg border">
              {cardioTypes.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
              <option value="">Other</option>
            </select>
            {!selType && (
              <input type="text" value={extra.name} onChange={(e) => setX("name", e.target.value)}
                     onKeyDown={(e) => { if (e.key === "Enter") submitExtra(); }}
                     placeholder="e.g. Long walk"
                     style={{ borderColor: BORDER, background: BG }} className="w-full text-xs px-2.5 py-1.5 rounded-lg border" />
            )}
            <div className="grid grid-cols-4 gap-1.5">
              {[["dur", "min or m:ss"], ["dist", "km"], ["hrAvg", "avg bpm"], ["hrMax", "max bpm"]].map(([k, ph]) => (
                <input key={k} type="text" inputMode={k === "dur" ? "text" : "decimal"} value={extra[k]}
                       onChange={(e) => setX(k, e.target.value)} placeholder={ph} aria-label={ph}
                       style={{ fontFamily: FONT_MONO, borderColor: BORDER, background: BG, color: TEXT_PRIMARY }}
                       className="min-w-0 text-xs px-1.5 py-1.5 rounded-lg border" />
              ))}
            </div>
            <button onClick={submitExtra}
                    style={{ background: CATS.activity.color, color: ON_ACCENT }} className="w-full text-xs font-semibold px-3 py-1.5 rounded-lg">Add</button>
          </div>
        </div>
      </div>
    </div>
  );
}

function Section({ title, subtitle, color, defaultOpen, children }) {
  const { BG, CARD, BORDER, TEXT_PRIMARY, TEXT_SECONDARY, TEXT_MUTED, ACCENT, ACCENT_2,
          HEAT_RGB, FONT_DISPLAY, FONT_BODY, FONT_MONO, FONT_IMPORT, CATS, OK_COLOR,
          ON_ACCENT, KNOB, TINT, BADGE } = useTheme();
  const [open, setOpen] = useState(Boolean(defaultOpen));
  return (
    <div style={{ background: CARD, borderColor: BORDER }} className="rounded-2xl border overflow-hidden">
      <button onClick={() => setOpen((v) => !v)} style={{ borderLeftColor: color }}
              className="w-full text-left border-l-4 px-4 py-3 flex items-center justify-between gap-2">
        <div>
          <p style={{ fontFamily: FONT_DISPLAY }} className="text-sm font-semibold">{title}</p>
          {subtitle && <p style={{ color: TEXT_MUTED }} className="text-[11px] mt-0.5">{subtitle}</p>}
        </div>
        <ChevronDown size={16} style={{ color: TEXT_MUTED, transform: open ? "rotate(180deg)" : "none", transition: "transform 200ms", flexShrink: 0 }} />
      </button>
      {open && <div style={{ borderColor: BORDER }} className="border-t px-4 py-3 text-sm space-y-3">{children}</div>}
    </div>
  );
}

function ExerciseList({ exercises, color }) {
  const { BG, CARD, BORDER, TEXT_PRIMARY, TEXT_SECONDARY, TEXT_MUTED, ACCENT, ACCENT_2,
          HEAT_RGB, FONT_DISPLAY, FONT_BODY, FONT_MONO, FONT_IMPORT, CATS, OK_COLOR,
          ON_ACCENT, KNOB, TINT, BADGE } = useTheme();
  return (
    <div className="space-y-1.5">
      {exercises.map((e) => (
        <div key={e.id} className="flex items-center justify-between gap-2 text-xs">
          <span className="flex-1">{e.name}</span>
          <span style={{ fontFamily: FONT_MONO, color: TEXT_MUTED }} className="shrink-0">{e.presc}</span>
          {e.video && (
            <a href={e.video} target="_blank" rel="noopener noreferrer" style={{ color }} className="shrink-0 p-2 -m-2" aria-label="Watch demonstration">
              <ExternalLink size={12} />
            </a>
          )}
        </div>
      ))}
    </div>
  );
}


/**
 * Supplies the theme to the whole tree.
 *
 * Phase 0 hands over the single theme this client already used, so nothing
 * changes visually. Phase 3 replaces the constant with state plus a stored
 * setting, and the switcher works without touching any call site.
 */
/**
 * The stored theme, read SYNCHRONOUSLY so the very first paint is already in
 * the right theme. Settings load asynchronously; reading them the normal way
 * would paint the default theme first and then jump, on every app open.
 * Same key and format the store uses: STORAGE_PREFIX + "settings", JSON.
 */
function readStoredThemeId() {
  try {
    const raw = window.localStorage.getItem(STORAGE_PREFIX + "settings");
    const id = raw ? JSON.parse(raw).theme : null;
    return THEMES[id] ? id : DEFAULT_THEME_ID;
  } catch (e) {
    return DEFAULT_THEME_ID;
  }
}

export default function HennaApp() {
  const [themeId, setThemeId] = useState(readStoredThemeId);
  const theme = useMemo(() => makeTheme(themeId), [themeId]);

  // The installed app's status bar. index.html holds the default theme's value
  // for first paint; this keeps it in step when the theme changes.
  useEffect(() => {
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", theme.STATUS_BAR);
  }, [theme]);

  return (
    <ThemeContext.Provider value={theme}>
      <AppInner setThemeId={setThemeId} />
    </ThemeContext.Provider>
  );
}
