// test-weekly-review.mjs — the weekly review: a card on Today, a history in Progress.
// Run: node test-weekly-review.mjs   — MUST end "0 failed".
//      (no network; the app runs in a fake browser)
//
// What must hold:
//   - a person without reviews sees exactly the app they had;
//   - a review is in one place at a time: on Today until Done, then in Progress;
//   - Done writes `cleared_at` on that one row and nothing else, anywhere;
//   - a save that did not happen is never shown as one.
// All texts are invented. Byte-identical in all four client repos.
import { JSDOM, VirtualConsole } from "jsdom";
import fs from "fs";
import os from "os";
import path from "path";
import { execSync } from "child_process";
import assert from "node:assert/strict";
import { readReviews, cardReview, pastReviews, weekLabel } from "./src/core/weekly-review.js";
import { dateKey } from "./src/core/engine.js";
import { CONSENT_VERSION } from "./src/core/consent.js";

let pass = 0, fail = 0;
const ok = (name, fn) => {
  try { if (fn() === false) throw new Error("condition is false"); pass++; console.log(`  ok   ${name}`); }
  catch (err) { fail++; console.log(`  FAIL ${name}\n       ${String(err.message).split("\n").slice(0, 8).join("\n       ")}`); }
};
const done = () => { console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0); };
process.on("uncaughtException", (e) => { console.log("FAIL (crash): " + e.message); fail++; done(); });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/* ------------------------------- 1. the rules ------------------------------ */
console.log("--- 1. the rules ---");
{
  const ME = "me", full = {
    v: 1, summary: "A good week.", good: ["Two sessions done."], stand: ["On track."], last: "You tried the first idea.",
    ideas: [{ title: "Idea one", text: "Why one." }, { title: "Idea two", text: "Why two." }], pick: { idea: 2, why: "It helps most." },
  };
  const row = (week_start, over = {}) => ({ user_id: ME, week_start, review: full, created_at: "2027-03-08T07:00:00Z", cleared_at: null, ...over });
  const weeks = (l) => l.map((r) => r.week);

  ok("no rows, for every kind of nothing", () => {
    for (const none of [[], null, undefined]) {
      assert.deepEqual(readReviews(none, ME), []);
      assert.equal(cardReview(readReviews(none, ME), "2027-03-08"), null);
      assert.deepEqual(pastReviews(readReviews(none, ME), "2027-03-08"), []);
    }
  });
  ok("a full review", () => assert.deepEqual(readReviews([row("2027-03-01")], ME), [{
    week: "2027-03-01", cleared: false, summary: "A good week.", good: ["Two sessions done."], stand: ["On track."],
    last: "You tried the first idea.", ideas: full.ideas, pick: { title: "Idea two", why: "It helps most." } }]));
  ok("another person's row is ignored", () => assert.deepEqual(readReviews([row("2027-03-01", { user_id: "other" })], ME), []));
  ok("newest week first, whatever the order of the rows", () =>
    assert.deepEqual(weeks(readReviews([row("2027-02-22"), row("2027-03-08"), row("2027-03-01")], ME)), ["2027-03-08", "2027-03-01", "2027-02-22"]));
  ok("a row without a summary or a real date is not shown", () => {
    assert.deepEqual(readReviews([row("2027-03-01", { review: { good: ["x"] } }), row("2027-03-01", { review: null }), row("2027-03-01", { review: "text" }), row(null), row("March")], ME), []);
  });
  ok("wrong kinds are left out, the rest is shown", () => {
    const [r] = readReviews([row("2027-03-01", { review: { summary: " Hi. ", good: "no list", stand: [1, "", " ok ", null], last: 5, ideas: [null, { text: "no title" }, { title: "T" }], pick: { idea: 9, why: "x" } } })], ME);
    assert.deepEqual(r, { week: "2027-03-01", cleared: false, summary: "Hi.", good: [], stand: ["ok"], last: "", ideas: [{ title: "T", text: "" }], pick: null });
  });
  ok("pick: none, 0, text and missing why", () => {
    const pick = (p) => readReviews([row("2027-03-01", { review: { ...full, pick: p } })], ME)[0].pick;
    for (const p of [undefined, null, {}, { idea: 0 }, { idea: "2" }, { idea: 1.5 }]) assert.equal(pick(p), null);
    assert.deepEqual(pick({ idea: 1 }), { title: "Idea one", why: "" });
  });
  const two = readReviews([row("2027-03-01"), row("2027-02-22")], ME);
  ok("the newest is on Today, the older one in Progress though it was never cleared", () => {
    assert.equal(cardReview(two, "2027-03-08").week, "2027-03-01");
    assert.deepEqual(weeks(pastReviews(two, "2027-03-08")), ["2027-02-22"]);
  });
  ok("cleared: gone from Today, first in Progress, and the older one does not come back", () => {
    const l = readReviews([row("2027-03-01", { cleared_at: "2027-03-08T08:00:00Z" }), row("2027-02-22")], ME);
    assert.equal(cardReview(l, "2027-03-08"), null);
    assert.deepEqual(weeks(pastReviews(l, "2027-03-08")), ["2027-03-01", "2027-02-22"]);
  });
  ok("stays through Sunday, out of date on the Monday when the next one is due", () => {
    assert.equal(cardReview(two, "2027-03-14").week, "2027-03-01");
    assert.equal(cardReview(two, "2027-03-15"), null);
    assert.deepEqual(weeks(pastReviews(two, "2027-03-15")), ["2027-03-01", "2027-02-22"]);
  });
  ok("every review is in exactly one place on every day", () => {
    for (let d = 1; d <= 31; d++) {
      const day = `2027-03-${String(d).padStart(2, "0")}`, card = cardReview(two, day);
      assert.equal(pastReviews(two, day).length + (card ? 1 : 0), two.length);
    }
  });
  ok("over new year and the change to summer time", () => {
    assert.equal(weekLabel("2026-12-28"), "28 Dec – 3 Jan");
    assert.equal(weekLabel("2027-03-22"), "22 Mar – 28 Mar");
    const l = readReviews([row("2027-03-22")], ME);
    assert.equal(cardReview(l, "2027-04-04").week, "2027-03-22");
    assert.equal(cardReview(l, "2027-04-05"), null);
  });
}

/* -------------------------------- 2. the app ------------------------------- */
console.log("--- 2. the real app, server faked ---");
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "weekly-review-"));
process.on("exit", () => fs.rmSync(TMP, { recursive: true, force: true }));
const build = (entry, name) => {
  const out = path.join(TMP, name);
  execSync(`npx esbuild "${entry}" --bundle --outfile="${out}" --loader:.jsx=jsx --log-level=error`,
    { env: { ...process.env, NODE_PATH: path.resolve("node_modules") } });
  return fs.readFileSync(out, "utf8");
};
const bundle = build("src/entry.jsx", "app.js");
const prefix = fs.readFileSync("src/config.jsx", "utf8").match(/STORAGE_PREFIX\s*=\s*"([^"]+)"/)[1];

const UID = "00000000-0000-4000-8000-0000000000aa";
const OTHER = "00000000-0000-4000-8000-0000000000bb";
const now = new Date();
const K = (n) => { const d = new Date(now); d.setDate(d.getDate() - n); return dateKey(d); };
const sinceMonday = (now.getDay() + 6) % 7;
const LAST = K(sinceMonday + 7), BEFORE = K(sinceMonday + 14); // the Mondays of the last two full weeks

const FULL = {
  v: 1, summary: "A good week.", good: ["Point one.", "Point two."], stand: ["Point three."], last: "You tried it.",
  ideas: [{ title: "Idea one", text: "Reason one." }, { title: "Idea two", text: "Reason two." }], pick: { idea: 2, why: "It is the easiest." },
};
const review = (week_start, over = {}) => ({ user_id: UID, week_start, review: FULL, created_at: now.toISOString(), cleared_at: null, ...over });
const OLDER = { v: 1, summary: "An earlier week.", last: "Nothing to add." };

const jwt = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const exp = Math.floor(Date.now() / 1000) + 7200;
const session = {
  access_token: `x.${jwt({ sub: UID, exp, email: "t@example.com", role: "authenticated" })}.y`,
  token_type: "bearer", expires_in: 7200, expires_at: exp, refresh_token: "r1",
  user: { id: UID, email: "t@example.com", aud: "authenticated", role: "authenticated" },
};
const consentRows = ["C1", "C2"].map((code) => ({
  id: `consent-${code}`, user_id: UID, code, text_version: CONSENT_VERSION, language: "en",
  given_at: now.toISOString(), ended_at: null, end_reason: null,
}));
const LOG = { [K(1)]: { done: { "made-up": true }, notes: "A note", numbers: {} }, [K(3)]: { done: { "made-up": true } } };

/**
 * The app, signed in, with `rows` as the table. `server` can be changed while it runs:
 * fails (reads give an error), refuse (an update gives no error and no row), offline,
 * hold (an update waits for this promise).
 */
async function boot(rows, { code = bundle, log = LOG, consentFails = false, nights = [], ...flags } = {}) {
  const errors = [];
  const vc = new VirtualConsole();
  vc.on("jsdomError", (e) => errors.push(e.message));
  vc.on("error", (...a) => errors.push(a.map(String).join(" ").slice(0, 200)));
  const dom = new JSDOM(`<!DOCTYPE html><div id="root"></div>`, {
    url: "https://yellowg-dev.github.io/Test-PTapp/", runScripts: "outside-only", pretendToBeVisual: true, virtualConsole: vc,
  });
  const w = dom.window, d = w.document;
  w.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  w.scrollTo = () => {};
  const server = { rows, calls: [], ...flags };
  w.fetch = async (url, opt = {}) => {
    const u = new URL(String(url)), method = (opt.method || "GET").toUpperCase();
    server.calls.push({ path: u.pathname, q: u.searchParams, method, body: opt.body ? String(opt.body) : null });
    if (server.offline) throw new TypeError("Failed to fetch");
    let status = 200, json = [];
    if (u.pathname === "/rest/v1/weekly_reviews") {
      if (method === "GET") {
        // What the server had when the question arrived, however late the answer is.
        json = JSON.parse(JSON.stringify(server.rows));
        if (server.holdRead) await server.holdRead;
        if (server.fails) { status = 400; json = { message: "stubbed failure" }; }
      } else {
        if (server.hold) await server.hold;
        const hit = server.refuse ? [] : server.rows.filter((r) => `eq.${r.user_id}` === u.searchParams.get("user_id") && `eq.${r.week_start}` === u.searchParams.get("week_start"));
        hit.forEach((r) => Object.assign(r, JSON.parse(opt.body)));
        json = hit.map((r) => ({ week_start: r.week_start }));
      }
    } else if (u.pathname === "/rest/v1/day_logs" && method === "GET") json = Object.entries(log).map(([day, payload]) => ({ day, payload }));
    else if (u.pathname === "/rest/v1/user_settings") json = null;
    else if (u.pathname === "/rest/v1/consents") {
      if (consentFails) { status = 400; json = { message: "stubbed failure" }; } else json = consentRows;
    } else if (u.pathname === "/rest/v1/wearable_days") json = nights;
    else if (u.pathname.startsWith("/functions/v1/")) json = { ok: true };
    const text = JSON.stringify(json);
    return { ok: status < 300, status, statusText: "", headers: { get: (h) => (/content-type/i.test(h) ? "application/json" : null) }, json: async () => json, text: async () => text };
  };
  w.localStorage.setItem(prefix + "auth", JSON.stringify(session));
  w.localStorage.setItem(prefix + "log", JSON.stringify(log));
  w.eval(code);
  await wait(3800); // past the 2.5 s upload debounce
  const buttons = (t, root = d) => [...root.querySelectorAll("button")].filter((b) => b.textContent.trim() === t);
  const a = {
    w, d, server, errors,
    click: async (el, ms = 80) => { if (!el) throw new Error("nothing to click"); el.click(); await wait(ms); },
    tap: (t, root) => a.click(buttons(t, root)[0]),
    go: (label) => a.click(d.querySelector(`[aria-label="${label}"]`)),
    button: (t, root) => buttons(t, root)[0],
    card: () => d.querySelector("[data-week-review]"),
    cards: () => d.querySelectorAll("[data-week-review]").length,
    // The Progress section, or undefined.
    section: () => [...d.querySelectorAll("button")].find((b) => b.querySelector("p")?.textContent === "Weekly reviews")?.parentElement,
    past: () => [...d.querySelectorAll("[data-past-review]")],
    html: () => d.getElementById("root").innerHTML,
    updates: () => server.calls.filter((c) => c.path === "/rest/v1/weekly_reviews" && c.method !== "GET"),
    reads: () => server.calls.filter((c) => c.path === "/rest/v1/weekly_reviews" && c.method === "GET").length,
    otherWrites: () => server.calls.filter((c) => c.path.startsWith("/rest/v1/") && c.path !== "/rest/v1/weekly_reviews" && !["GET", "HEAD"].includes(c.method)),
    stored: () => Object.fromEntries(["log", "overrides", "settings"].map((k) => [k, w.localStorage.getItem(prefix + k)])),
    device: () => JSON.stringify({ ...w.localStorage }),
    // Back to the app, eleven minutes later.
    comeBack: async () => {
      w.eval("{ const n = Date.now; Date.now = () => n() + 11 * 60 * 1000; }");
      d.dispatchEvent(new w.Event("visibilitychange", { bubbles: true }));
      await wait(400);
    },
  };
  return a;
}

/** The filled button on the card. The other one must be outlined, in the same size. */
function filledButton(a) {
  const both = [...a.card().querySelectorAll("button")];
  const filled = both.filter((b) => b.style.background || b.style.backgroundColor);
  assert.equal(filled.length, 1);
  assert.equal(both[0].className, both[1].className);
  assert.ok(both.every((b) => /\bborder\b/.test(b.className)));
  return filled[0].textContent;
}

/** Every screen, as drawn. Closes the window: this test opens many. */
async function screens(a) {
  const out = { Today: a.html() };
  for (const t of ["Train", "Calendar", "Progress", "Program"]) { await a.tap(t); out[t] = a.html(); }
  a.w.close();
  return out;
}

const scenarios = {
  "a person without reviews": async () => {
    const a = await boot([]);
    const own = await screens(a);
    const failed = await screens(await boot([], { fails: true }));
    const others = await screens(await boot([review(LAST, { user_id: OTHER })]));
    const empty = await screens(await boot([], { log: {} }));
    ok("no reviews: no card, no section, no mention on any screen", () => {
      for (const s of [own, empty]) for (const html of Object.values(s)) assert.ok(!/data-week-review|data-past-review|Weekly reviews|Your week</.test(html));
      assert.ok(empty.Progress.includes("Nothing here yet"));
    });
    ok("the table was asked, for this person only", () => {
      const q = a.server.calls.find((c) => c.path === "/rest/v1/weekly_reviews").q;
      assert.equal(q.get("user_id"), `eq.${UID}`);
      assert.equal(q.get("order"), "week_start.desc");
      assert.equal(q.get("limit"), "60");
    });
    ok("a failed read, or only another person's row, looks the same as no reviews", () => { assert.ok(failed.Today === own.Today && failed.Progress === own.Progress); assert.ok(others.Today === own.Today && others.Progress === own.Progress); });

    // Against the app before this feature. Once the feature is on main there is no
    // such app to compare with, so this part ends by itself.
    let before = null;
    try {
      const at = path.join(TMP, "main");
      fs.mkdirSync(at);
      execSync(`git archive --format=tar -o "${path.join(TMP, "main.tar")}" origin/main src`, { stdio: "ignore" });
      execSync("tar -xf main.tar -C main", { cwd: TMP, stdio: "ignore" });
      if (!fs.existsSync(path.join(at, "src/core/weekly-review.js"))) before = build(path.join(at, "src/entry.jsx"), "main.js");
    } catch (e) { console.log("  (origin/main cannot be read here)"); }
    if (!before) { console.log("  note not compared with main: it has the weekly review, or cannot be read"); return; }
    const old = await screens(await boot([], { code: before }));
    const oldEmpty = await screens(await boot([], { code: before, log: {} }));
    for (const t of Object.keys(old)) ok(`${t} is exactly the one on main, with and without a log`, () => { assert.ok(own[t] === old[t], "differs"); assert.ok(empty[t] === oldEmpty[t], "differs without a log"); });
  },

  "the card": async () => {
    const a = await boot([review(LAST), review(BEFORE, { review: OLDER })]);
    const stored = a.stored();
    const c = () => a.card();
    ok("one card, for the newest of two uncleared rows", () => { assert.equal(a.cards(), 1); assert.equal(c().dataset.weekReview, LAST); });
    ok("it is the first thing under the tabs", () => {
      const tabs = a.button("Today").parentElement;
      assert.ok(tabs.nextElementSibling === c());
    });
    ok("closed: title, week, summary, the one idea and two buttons", () => {
      assert.equal(c().textContent, `Your week${weekLabel(LAST)}A good week.If you only do one: Idea twoReadDone`);
      assert.equal(a.button("Read", c()).getAttribute("aria-expanded"), "false");
      assert.ok([...c().querySelectorAll("button")].every((b) => /\bmin-h-\[44px\]/.test(b.className)));
    });
    ok("closed: Read is the filled button, Done is outlined", () => assert.equal(filledButton(a), "Read"));
    await a.tap("Read", c());
    ok("open: Done is the filled button, Close is outlined", () => assert.equal(filledButton(a), "Done"));
    ok("open: every part, in order", () => {
      assert.equal(c().textContent, `Your week${weekLabel(LAST)}A good week.`
        + "What went wellPoint one.Point two.Where you standPoint three.Last week's ideasYou tried it."
        + "Ideas for this weekIdea one. Reason one.Idea two. Reason two."
        + "If you only do one: Idea two. It is the easiest.CloseDone");
      assert.equal(c().querySelectorAll("ol > li").length, 2);
      assert.equal(a.button("Close", c()).getAttribute("aria-expanded"), "true");
    });
    await a.tap("Close", c());
    ok("Close closes it", () => assert.ok(!c().querySelector("[data-review-text]") && a.button("Read", c())));
    await a.go("Previous day");
    ok("not on yesterday", () => assert.equal(a.cards(), 0));
    await a.go("Next day"); await a.go("Next day");
    ok("not on tomorrow", () => assert.equal(a.cards(), 0));
    await a.go("Previous day");
    ok("back on today", () => assert.equal(a.cards(), 1));
    for (const t of ["Train", "Calendar", "Program"]) { await a.tap(t); ok(`not in ${t}`, () => assert.equal(a.cards(), 0)); }

    await a.tap("Progress");
    ok("Progress: only the older one, in a closed section", () => {
      assert.equal(a.cards(), 0);
      assert.equal(a.section().textContent, "Weekly reviews1 review");
      assert.equal(a.past().length, 0);
    });
    await a.click(a.section().querySelector("button"));
    ok("opened: its week and summary", () => assert.deepEqual(a.past().map((r) => r.textContent), [`${weekLabel(BEFORE)}An earlier week.`]));

    // Done.
    await a.tap("Today");
    let release;
    a.server.hold = new Promise((r) => { release = r; });
    await a.tap("Done", c());
    ok("Done: busy while saving, and the card waits", () => { const b = a.button("Saving…", c()); assert.ok(b.disabled); });
    await a.click(a.button("Saving…", c()));
    release(); await wait(150);
    ok("saved: the card is gone, and the older one does not take its place", () => assert.equal(a.cards(), 0));
    ok("one update: this person, this week, cleared_at only", () => {
      assert.equal(a.updates().length, 1);
      const [u] = a.updates();
      assert.equal(u.method, "PATCH");
      assert.equal(u.q.get("user_id"), `eq.${UID}`);
      assert.equal(u.q.get("week_start"), `eq.${LAST}`);
      assert.deepEqual(Object.keys(JSON.parse(u.body)), ["cleared_at"]);
      assert.ok(Math.abs(Date.parse(JSON.parse(u.body).cleared_at) - Date.now()) < 60000);
    });
    await a.tap("Progress");
    await a.click(a.section().querySelector("button"));
    ok("and it is in Progress, newest first", () => {
      assert.match(a.section().textContent, /^Weekly reviews2 reviews/);
      assert.deepEqual(a.past().map((r) => r.dataset.pastReview), [LAST, BEFORE]);
    });
    await a.click(a.past()[0].querySelector("button"));
    ok("a tap there opens the same full text, without Read or Done", () => {
      assert.equal(a.past()[0].querySelector("[data-review-text]").textContent,
        "What went wellPoint one.Point two.Where you standPoint three.Last week's ideasYou tried it."
        + "Ideas for this weekIdea one. Reason one.Idea two. Reason two.If you only do one: Idea two. It is the easiest.");
      assert.equal(a.past()[0].querySelectorAll("button").length, 1);
    });
    await wait(2800); // past the upload debounce
    ok("log, overrides and settings are untouched, on the device and on the server", () => { assert.deepEqual(a.stored(), stored); assert.deepEqual(a.otherWrites(), []); });
    ok("nothing of a review is stored on the device", () => assert.ok(!/A good week|An earlier week|Idea one|weekly_review/.test(a.device())));
    ok("no errors", () => assert.deepEqual(a.errors, []));
  },

  "a save that did not happen": async () => {
    const a = await boot([review(LAST)], { refuse: true });
    const message = "Could not save. Try again when you are online.";
    await a.tap("Done", a.card()); await wait(100);
    ok("no error and no row back: the card stays and says so", () => { assert.ok(a.card().textContent.endsWith(message)); assert.ok(!a.button("Done", a.card()).disabled); });
    a.server.refuse = false; a.server.offline = true;
    await a.tap("Done", a.card()); await wait(100);
    ok("no connection: the card stays and says so", () => assert.ok(a.card().textContent.endsWith(message)));
    await a.tap("Progress");
    ok("not saved, so not in Progress", () => assert.ok(!a.section()));
    await a.tap("Today");
    a.server.offline = false;
    await a.tap("Done", a.card()); await wait(100);
    ok("a later try works", () => assert.equal(a.cards(), 0));
  },

  "consent not checked": async () => {
    const a = await boot([review(LAST)], { consentFails: true });
    await a.tap("Done", a.card()); await wait(100);
    ok("without a confirmed C1 nothing is written, and the card says it was not saved", () => {
      assert.equal(a.updates().length, 0);
      assert.match(a.card().textContent, /Could not save/);
    });
  },

  "coming back to the app": async () => {
    const a = await boot([review(LAST), review(BEFORE, { review: OLDER })]);
    a.server.fails = true;
    let n = a.reads();
    await a.comeBack();
    ok("a failed second read keeps the card", () => { assert.ok(a.reads() > n); assert.equal(a.card().dataset.weekReview, LAST); });
    await a.tap("Progress");
    ok("a failed second read keeps the history", () => assert.ok(a.section()));
    await a.tap("Today");
    // Supabase announces the same user again when the app comes to the front.
    a.w.localStorage.setItem(prefix + "auth", JSON.stringify({ ...session, user: { ...session.user, updated_at: now.toISOString() } }));
    n = a.reads();
    a.d.dispatchEvent(new a.w.Event("visibilitychange", { bubbles: true })); await wait(300);
    ok("the same user announced again: nothing is emptied or read again", () => { assert.equal(a.cards(), 1); assert.equal(a.reads(), n); });

    // A read that started before Done and answers after it.
    a.server.fails = false;
    let answer;
    a.server.holdRead = new Promise((r) => { answer = r; });
    await a.comeBack();
    await a.tap("Done", a.card()); await wait(100);
    answer(); await wait(200);
    ok("a slow read does not bring a cleared card back", () => assert.equal(a.cards(), 0));
    a.server.holdRead = null;
    a.server.rows = [review(LAST, { cleared_at: now.toISOString() })];
    await a.comeBack();
    ok("the next read is used", () => assert.equal(a.cards(), 0));
  },

  "signing out": async () => {
    const a = await boot([review(LAST), review(BEFORE, { review: OLDER })]);
    await a.go("Settings");
    await a.tap("Sign out"); await wait(400);
    ok("signing out removes the card", () => assert.equal(a.cards(), 0));
    await a.tap("Progress");
    ok("signing out removes the history", () => assert.ok(!a.section()));
  },

  "odd reviews": async () => {
    const small = await boot([review(LAST, { review: { summary: "Short." } })]);
    await small.tap("Read", small.card());
    ok("only a summary: no empty headings", () => { assert.equal(small.card().textContent, `Your week${weekLabel(LAST)}Short.CloseDone`); assert.deepEqual(small.errors, []); });

    const wrong = await boot([review(LAST, { review: { summary: "Odd.", good: "text", stand: [1, null, "Fine."], last: {}, ideas: [null, { title: 5 }, { title: "Kept" }], pick: { idea: "1" } } }), review(BEFORE, { review: 7 }), null]);
    await wrong.tap("Read", wrong.card());
    ok("wrong kinds: what can be shown is shown", () => { assert.equal(wrong.card().textContent, `Your week${weekLabel(LAST)}Odd.Where you standFine.Ideas for this weekKept.CloseDone`); assert.deepEqual(wrong.errors, []); });

    const ends = ["Plain", "Stop.", "Wow!", "Why?"];
    const stops = await boot(ends.map((_, i) => review(K(sinceMonday + 7 * (i + 1)), {
      review: { summary: "S.", ideas: ends.map((title) => ({ title, text: "Reason." })), pick: { idea: i + 1, why: "Because." } },
    })));
    await stops.tap("Read", stops.card());
    const shown = [stops.card().querySelector("[data-review-text]")];
    await stops.tap("Progress");
    await stops.click(stops.section().querySelector("button"));
    for (const r of stops.past()) { await stops.click(r.querySelector("button")); shown.push(r.querySelector("[data-review-text]")); }
    ok("a title gets a full stop, in the list and in the last line, unless it ends with . ! or ?", () => {
      const want = ["Plain.", "Stop.", "Wow!", "Why?"];
      shown.forEach((el, i) => {
        assert.deepEqual([...el.querySelectorAll("li")].map((li) => li.textContent), want.map((t) => `${t} Reason.`));
        assert.equal(el.lastElementChild.textContent, `If you only do one: ${want[i]} Because.`);
      });
      assert.equal(shown.length, 4);
    });

    const code = "<b>bold</b><script>window.bad = 1</script>";
    const html = await boot([review(LAST, { review: { summary: code, good: [code], stand: [code], last: code, ideas: [{ title: code, text: code }], pick: { idea: 1, why: code } } })], { log: {} });
    await html.tap("Read", html.card());
    ok("tags are shown as the characters they are", () => {
      assert.equal(html.card().textContent.split(code).length - 1, 8);
      assert.ok(!html.card().querySelector("b, script") && html.w.bad === undefined);
    });
    await html.tap("Done", html.card()); await wait(100);
    await html.tap("Progress");
    ok("an otherwise empty Progress shows the reviews too", () => { assert.ok(html.d.body.textContent.includes("Nothing here yet")); assert.ok(html.section()); });
  },

  "the place in Progress": async () => {
    const nights = [{ user_id: UID, vendor: "oura", day: K(0), sleep_minutes: 420, readiness: 80, resting_hr: 50, hrv: 50, steps: 100 }];
    const a = await boot([review(BEFORE, { cleared_at: now.toISOString() })], { nights });
    ok("a cleared review is not on Today", () => assert.equal(a.cards(), 0));
    await a.tap("Progress");
    ok("right under the Recovery card", () => assert.equal(a.section().previousElementSibling.querySelector("h2")?.textContent, "Recovery"));
  },
};
// Each has its own browser window, so they share the waiting time.
await Promise.all(Object.entries(scenarios).map(async ([name, run]) => {
  try { await run(); } catch (e) { fail++; console.log(`  FAIL ${name} — ${e.stack.split("\n").slice(0, 3).join(" ")}`); }
}));
done();
