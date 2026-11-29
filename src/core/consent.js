// Consents — the texts a person agrees to, and how to read their state.
//
// BYTE-IDENTICAL in all five repos (the four client apps and Coach). Plain JS,
// no React and no imports, so it runs in node tests and in both apps as is.
// Talking to Supabase lives elsewhere: the client wrappers fetchConsents,
// giveConsent and withdrawConsent are in each client's supabase.js, because
// they need getClient() and the Coach has its own.
//
// Step 10 Phase 3 (written 28 Nov 2026 from the Phase 0 data-protection draft).
//   C1  coaching and training data — required. No C1 on the current text means
//       nothing of this person's reaches the cloud.
//   C2  wearable data — optional. Needs an active C1 (the database enforces it).
//   C3  AI drafting — not collected until Step 11. Ignored here.
//
// The database (public.consents) keeps one ACTIVE row per user and code
// (ended_at is null). Giving consent on a new text ends the old row with
// end_reason "superseded"; withdrawing ends it with "withdrawn". Ended rows are
// kept, which is what lets the history be shown.

/** The version of the texts below. Change it whenever a text changes. */
export const CONSENT_VERSION = "2026-11-28-v1";

/** The public privacy notice. Same URL as before Phase 3. */
export const NOTICE_URL = "https://coach.yellowg.fi/privacy.html";

/** The consent texts, verbatim, version CONSENT_VERSION. */
export const CONSENT_TEXTS = {
  C1: {
    title_fi: "Valmennus ja harjoitustiedot (pakollinen)",
    title_en: "Coaching and training data (required)",
    fi:
      "Annan nimenomaisen suostumukseni siihen, että Juha Elo käsittelee alkukartoituksessa antamiani " +
      "terveyttä koskevia tietoja (esim. vammat, sairaudet, rajoitteet) sekä sovellukseen kirjaamiani " +
      "harjoitustietoja harjoitusohjelmani laatimiseksi ja valmennukseni seuraamiseksi. Voin peruuttaa " +
      "suostumuksen milloin tahansa.",
    en:
      "I explicitly consent to Juha Elo processing the health information I give in my intake (for " +
      "example injuries, conditions, limitations) and the training data I log in the app, in order to " +
      "design my training programme and follow my coaching. I can withdraw this consent at any time.",
  },
  C2: {
    title_fi: "Älylaitteiden tiedot (vapaaehtoinen)",
    title_en: "Wearable data (optional)",
    fi:
      "Annan nimenomaisen suostumukseni siihen, että sovellus hakee Oura- ja/tai Polar-tililtäni uni-, " +
      "palautumis-, syke-, askel- ja harjoitustietoja ja että Juha Elo käyttää niitä valmennukseni " +
      "seuraamiseen. Voin peruuttaa suostumuksen ja katkaista yhteyden milloin tahansa.",
    en:
      "I explicitly consent to the app fetching sleep, recovery, heart-rate, step and workout data from " +
      "my Oura and/or Polar account, and to Juha Elo using it to follow my coaching. I can withdraw this " +
      "consent and disconnect at any time.",
  },
};

export const CONSENT_CODES = ["C1", "C2"];

const time = (v) => {
  const t = Date.parse(v || "");
  return isNaN(t) ? -Infinity : t;
};

/**
 * One person's consent state. Pure.
 *
 * `rows` are that person's rows from public.consents (any order; rows of other
 * codes are ignored). Returns
 *
 *   { C1: "current" | "outdated" | "none",
 *     C2: "current" | "outdated" | "none",
 *     detail: { C1: {...}, C2: {...} } }
 *
 *   current   an active row (ended_at null) on `version`
 *   outdated  an active row on another version: the texts have changed since
 *   none      no active row — never given, or withdrawn
 *
 * C1 and C2 are plain strings so a caller can write `.C1 === "current"`.
 * `detail[code]` describes the NEWEST row of that code (by given_at), for
 * display: { given_at, ended_at, end_reason, text_version, language }, all
 * null when there is no row at all. A withdrawn consent therefore reads as
 * C1 "none" with detail.C1.end_reason "withdrawn" and its ended_at date.
 */
export function consentState(rows, version = CONSENT_VERSION) {
  const out = { detail: {} };
  for (const code of CONSENT_CODES) {
    const mine = (Array.isArray(rows) ? rows : [])
      .filter((r) => r && r.code === code)
      .sort((a, b) => time(b.given_at) - time(a.given_at));
    const active = mine.find((r) => r.ended_at == null) || null;
    out[code] = !active ? "none" : active.text_version === version ? "current" : "outdated";
    const newest = mine[0] || null;
    out.detail[code] = {
      given_at: newest ? newest.given_at || null : null,
      ended_at: newest ? newest.ended_at || null : null,
      end_reason: newest ? newest.end_reason || null : null,
      text_version: newest ? newest.text_version || null : null,
      language: newest ? newest.language || null : null,
    };
  }
  return out;
}
