// The AI allowance: every Workers AI call goes through here, one claim, run, settle. A kind
// ('reads': outlines, school calendars, schedules; 'cards': Generate here) opens a ticket, which
// is refused once the day's neurons reach the neuron ceiling the kinds share. The ticket claims
// one of the person's uses, tallies what each model call cost, then settles: done() records the
// neurons, failed(code) records them too and gives the use back (the give-back) when the model
// never gave a usable answer, at most GIVE_BACKS_PER_DAY a day. The caps and the day's usage are
// kept in app_meta; the extras bought with coins are read from the ledger.

import { HttpError } from './http.js';
import { claimWindow, giveBackTo, mayGiveBack, OUTLINE_DAILY_LIMIT, rateLimited } from './limits.js';
import { DAY_MS } from './time.js';
import { aiExtrasBought, dayOf } from './ledger.js';

/* Failures where the model never gave a usable answer (or ran out of time): the use is given back, so
   trying again does not spend the day's uses on Cloudflare's trouble. One set for every kind. */
export const GIVEN_BACK = new Set(['outline_quota', 'outline_unavailable', 'ai_timeout', 'outline_unreadable']);

export const DEFAULT_CAPS = { perUser: 3, extraMax: 2, ceiling: 4000 };
export const CAP_LIMITS = { perUser: [0, 20], extraMax: [0, 5], ceiling: [0, 9000] };

/* each model's price (developers.cloudflare.com/workers-ai/platform/pricing, checked 2026-12-11):
   neurons per million tokens [in, out]. A model not listed is priced as gpt-oss-120b. */
const PRICES = {
  '@cf/openai/gpt-oss-120b': [31_818, 68_182],
  '@cf/meta/llama-4-scout-17b-16e-instruct': [24_545, 77_273],
};
const DEFAULT_PRICE = PRICES['@cf/openai/gpt-oss-120b'];
/** The neurons a model call cost, from its reported tokens. */
export function neuronsOf(model, u) {
  const [inRate, outRate] = PRICES[model] || DEFAULT_PRICE;
  return Math.ceil(((u?.prompt_tokens || 0) * inRate + (u?.completion_tokens || 0) * outRate) / 1_000_000);
}

const utcDay = (now) => new Date(now).toISOString().slice(0, 10);

/* ── caps, usage and the ceiling, kept in app_meta ── */
export async function readCaps(db) {
  const row = await db.prepare("SELECT value FROM app_meta WHERE key = 'studyai_caps'").first();
  try {
    const v = row ? JSON.parse(row.value) : {};
    return Object.fromEntries(Object.entries(DEFAULT_CAPS).map(([k, d]) => [k, Number.isInteger(v?.[k]) ? v[k] : d]));
  } catch { return { ...DEFAULT_CAPS }; }
}
/** Save the caps (already validated) for the next call to read. */
export function saveCaps(db, caps, now = Date.now()) {
  return db.prepare("INSERT INTO app_meta (key, value, updated_at) VALUES ('studyai_caps', ?1, ?2) ON CONFLICT (key) DO UPDATE SET value = ?1, updated_at = ?2")
    .bind(JSON.stringify(caps), now).run();
}
export function validateCaps(body) {
  const out = {};
  for (const [k, [lo, hi]] of Object.entries(CAP_LIMITS)) {
    const v = body?.[k];
    if (!Number.isInteger(v) || v < lo || v > hi) throw new HttpError(400, { error: 'invalid', field: k });
    out[k] = v;
  }
  return out;
}
const usageKey = (day) => 'studyai_usage:' + day;
async function neuronsOn(db, day) {
  const row = await db.prepare('SELECT value FROM app_meta WHERE key = ?').bind(usageKey(day)).first();
  try { return JSON.parse(row?.value || '{}').neurons || 0; } catch { return 0; }
}
/**
 * Add to the day's usage, in one statement (two at once both count): the neurons, under the day and
 * under `byKind.<kind>`; and, for a card run, `made` generations under `provider` (1 for one that
 * made cards, 0 for one that failed after the model answered: its neurons still count toward the
 * ceiling). Reads never count as generations.
 */
function recordUsage(db, day, kind, provider, neurons, now, made) {
  const byProvider = provider ? [`json_object(?3, ?5)`, `, '$.byProvider.' || ?3, COALESCE(json_extract(value, '$.byProvider.' || ?3), 0) + ?5`] : ['json_object()', ''];
  return db.prepare(`INSERT INTO app_meta (key, value, updated_at)
    VALUES (?1, json_object('neurons', ?2, 'generations', ?5, 'byProvider', ${byProvider[0]}, 'byKind', json_object(?6, ?2)), ?4)
    ON CONFLICT (key) DO UPDATE SET updated_at = ?4, value = json_set(value,
      '$.neurons', COALESCE(json_extract(value, '$.neurons'), 0) + ?2,
      '$.generations', COALESCE(json_extract(value, '$.generations'), 0) + ?5,
      '$.byKind', json(COALESCE(json_extract(value, '$.byKind'), '{}')),
      '$.byKind.' || ?6, COALESCE(json_extract(value, '$.byKind.' || ?6), 0) + ?2${byProvider[1]})`)
    .bind(usageKey(day), neurons, provider || null, now, made, kind).run();
}

/* ── the uses: a 24-hour window per person and kind in request_limits ── */
const limitKey = { reads: (userId) => 'outline:' + userId, cards: (userId) => 'studyai:' + userId };

/**
 * Extra uses bought (`buy:ai:<day>:<n>` in the ledger). `n` is today's, in the person's own day:
 * what the shop still sells is by the day. `counted` is what adds to the limit now. The uses are
 * counted in a 24-hour window from the first one, which runs past midnight, so while a window is
 * live it is every extra bought since the window began or on the day it began (bought that morning,
 * used that evening). Counted by today alone, yesterday's uses stayed in the window while the
 * extras that paid for them dropped out at midnight, and one bought the next morning added nothing.
 */
async function extrasToday(db, userId, now) {
  const s = await db.prepare('SELECT tz, enabled FROM buddy_settings WHERE user_id = ?').bind(userId).first();
  const tz = s?.tz || 'UTC', day = dayOf(now, tz);
  const live = await db.prepare('SELECT reset_at FROM request_limits WHERE key = ? AND reset_at > ?').bind(limitKey.cards(userId), now).first();
  const began = live ? live.reset_at - DAY_MS : null;
  const { n, counted } = await aiExtrasBought(db, userId, { day, began, beganDay: began === null ? null : dayOf(began, tz) });
  return { day, n, counted, gameplay: s?.enabled === 1 };
}

/* what each kind allows a day, and how it says no: reads a fixed number; cards the cap plus the extras bought */
const KINDS = {
  reads: {
    giveBack: 'outline',
    busy: () => new HttpError(429, { error: 'ai_busy' }),
    uses: async () => ({ limit: OUTLINE_DAILY_LIMIT, spent: (wait) => rateLimited(wait, 'outline_limit') }),
  },
  cards: {
    giveBack: 'studyai',
    /* both say `paste: true`, so the browser offers Use your own AI at once */
    busy: () => new HttpError(429, { error: 'study_ai_busy', paste: true }),
    uses: async (db, userId, caps, now) => {
      const extras = await extrasToday(db, userId, now);
      return {
        limit: caps.perUser + extras.counted,
        spent: (wait) => new HttpError(429, { error: 'study_ai_cap', retryAfter: wait, extra: extras.gameplay && extras.n < caps.extraMax, paste: true }),
      };
    },
  },
};

/** What the model calls of one run cost: `add(model, u)` takes each call's reported tokens. */
function usageTally() {
  return {
    prompt_tokens: 0, completion_tokens: 0, neurons: 0,
    add(model, u) {
      this.prompt_tokens += u?.prompt_tokens || 0;
      this.completion_tokens += u?.completion_tokens || 0;
      this.neurons += neuronsOf(model, u);
    },
  };
}

/**
 * Opens a ticket for one AI run of `kind` ('reads' | 'cards'). Refused at the neuron ceiling: 429
 * ai_busy for reads, 429 study_ai_busy {paste: true} for cards. The ticket:
 * - `claim()` spends one use, or throws the kind's cap error (reads: outline_limit with retry-after;
 *   cards: study_ai_cap {retryAfter, extra, paste: true});
 * - `usage.add(model, u)` takes a model call's tokens;
 * - `done(provider)` records the neurons, and for cards one generation under `provider`; it never
 *   throws (a failed usage write is logged), so a run that answered stays answered;
 * - `failed(code)` records the neurons with no generation and gives the use back when it was
 *   claimed, `code` is in GIVEN_BACK and the day's give-backs allow it; resolves to whether it
 *   was given, and never throws.
 */
export async function openAllowance(env, userId, kind, now = Date.now()) {
  const k = KINDS[kind];
  if (!k) throw new Error('unknown AI allowance kind: ' + kind);
  const db = env.DB, day = utcDay(now);
  const caps = await readCaps(db);
  if ((await neuronsOn(db, day)) >= caps.ceiling) throw k.busy();
  const { limit, spent } = await k.uses(db, userId, caps, now);
  const usage = usageTally();
  let resetAt = null;
  return {
    usage,
    async claim() {
      const r = await claimWindow(db, limitKey[kind](userId), limit, now, DAY_MS);
      if (r.wait) throw spent(r.wait);
      resetAt = r.resetAt;
    },
    async done(provider) {
      /* the run answered: a usage write that fails is logged, never turned into a failed run */
      try {
        if (kind === 'cards') await recordUsage(db, day, kind, provider, usage.neurons, now, 1);
        else if (usage.neurons > 0) await recordUsage(db, day, kind, null, usage.neurons, now, 0);
      } catch (e) { console.error(`allowance ${kind}: usage not recorded:`, e?.message || e); }
    },
    async failed(code) {
      let given = false;
      try {
        /* a use is handed back only to the window it was claimed in (audit L6) */
        if (resetAt !== null && GIVEN_BACK.has(code) && await mayGiveBack(db, k.giveBack, userId, now)) {
          const r = await giveBackTo(db, limitKey[kind](userId), resetAt);
          given = r?.meta?.changes > 0;
        }
      } catch { /* the run failed already: its own error is the one to report */ }
      /* the use may come back, but the neurons were spent: they count toward the day's ceiling,
         or answers with nothing usable could run the model without limit */
      if (usage.neurons > 0) {
        try { await recordUsage(db, day, kind, null, usage.neurons, now, 0); } catch { /* the run failed already */ }
      }
      return given;
    },
  };
}

/* the card uses left in the window, with what the extras add */
async function cardsLeft(db, userId, caps, extras, now) {
  const row = await db.prepare('SELECT hits, reset_at FROM request_limits WHERE key = ?').bind(limitKey.cards(userId)).first();
  const live = row && row.reset_at > now;
  return { left: Math.max(0, caps.perUser + extras.counted - (live ? row.hits : 0)), resetAt: live ? row.reset_at : null };
}

/** The uses left in the person's 24-hour window: reads `{ left, limit }` (GET /api/ai/reads); cards `{ left, resetAt }`. */
export async function usesLeft(db, userId, kind, now = Date.now()) {
  if (kind === 'cards') return cardsLeft(db, userId, await readCaps(db), await extrasToday(db, userId, now), now);
  const row = await db.prepare('SELECT hits, reset_at FROM request_limits WHERE key = ?').bind(limitKey.reads(userId)).first();
  const used = row && row.reset_at > now ? row.hits : 0;
  return { left: Math.max(0, OUTLINE_DAILY_LIMIT - used), limit: OUTLINE_DAILY_LIMIT };
}

/** Generate here's uses for GET /api/study-ai/status: left today, the cap, extras still buyable, and whether the day's ceiling is open. */
export async function cardsStatus(db, userId, now = Date.now()) {
  const caps = await readCaps(db);
  const extras = await extrasToday(db, userId, now);
  const { left } = await cardsLeft(db, userId, caps, extras, now);
  return { left, perUser: caps.perUser, extraLeft: Math.max(0, caps.extraMax - extras.n), globalOpen: (await neuronsOn(db, utcDay(now))) < caps.ceiling };
}

/** GET /api/admin/study-ai: today's usage against the ceiling, the last 14 days, and the caps. */
export async function studyAiAdmin(db, now = Date.now()) {
  const caps = await readCaps(db);
  const days = Array.from({ length: 14 }, (_, i) => utcDay(now - i * DAY_MS));
  const rows = (await db.prepare(`SELECT key, value FROM app_meta WHERE key IN (${days.map(() => '?').join(', ')})`).bind(...days.map(usageKey)).all()).results;
  const byDay = new Map(rows.map((r) => { try { return [r.key.slice(usageKey('').length), JSON.parse(r.value)]; } catch { return [r.key, {}]; } }));
  const of = (d) => ({ day: d, neurons: byDay.get(d)?.neurons || 0, generations: byDay.get(d)?.generations || 0, byProvider: byDay.get(d)?.byProvider || {}, byKind: byDay.get(d)?.byKind || {} });
  return { today: { ...of(days[0]), ceiling: caps.ceiling }, last14: days.map(of), caps };
}
