// The Buddy ledger: the source keys (the only place that builds or reads the text in a `buddy_ledger` row's
// `source`), `owed` (every payment rule, on plain rows), and every write to and read of the ledger's rows.
// Each payment is keyed by its source key, so nothing pays twice; the formats here are the ones already
// stored, so they must not change.

import {
  BIG_FINISH_COINS, BIG_TYPES, CARD_COIN_CAP, DAY_MINUTES, FINISH_COINS, FINISHER_COINS, FOCUS_RATE, GRADE_BONUS, LOG_WINDOW_MS,
  MINUTES_PER_COIN, PERSONAL_FINISH_LIMIT, REVIEW_FINISH_LIMIT, REVIEW_ID, REVIEWS_PER_COIN, STREAK_COINS, STREAK_MAX, STREAK_MINUTES, STREAK_REVIEWS,
} from '../src/core/buddy-rules.ts';
import { localNow } from './push.js';
import { addDays } from './time.js';

/** The local YYYY-MM-DD of a time in the zone `tz`. */
export const dayOf = (ms, tz) => localNow(tz, ms).day;

/** Builders for each source key. `item` takes `u:<id>` or `c:<space>:<id>`; `grade` takes step `grade80` or `grade90`. */
export const SOURCE = {
  session: (id) => `session:${id}`,
  item: (key) => `item:${key}`,
  streak: (day) => `streak:${day}`,
  cards: (day) => `cards:${day}`,
  claim: (tier) => `claim:${tier}`,
  grade: (step, key) => `${step}:${key}`,
  buy: (sku, level) => `buy:${sku}:${level}`,
  buyAi: (day, n) => `buy:ai:${day}:${n}`,
  admin: (now, nonce) => `admin:${now}:${nonce}`,
};

/* a class's space id is 12 characters, [a-z0-9]; an item id may hold ':' */
const SPACE_ID = 12;

/**
 * Reads a source key into its record kind and parts: `{kind: 'session', id}`, `{kind: 'item', scope, spaceId?, itemId}`,
 * `{kind: 'streak' | 'cards', day}`, `{kind: 'claim', tier}`, `{kind: 'grade', step, key}`, `{kind: 'buy', sku, level}`,
 * `{kind: 'buyAi', day, n}`, `{kind: 'admin'}`, or `{kind: 'unknown'}`.
 */
export function parseSource(source) {
  const s = String(source);
  const rest = (prefix) => s.slice(prefix.length);
  if (s.startsWith('session:')) return { kind: 'session', id: rest('session:') };
  if (s.startsWith('item:u:')) return { kind: 'item', scope: 'u', itemId: rest('item:u:') };
  if (s.startsWith('item:c:')) {
    const r = rest('item:c:');
    return r[SPACE_ID] === ':' ? { kind: 'item', scope: 'c', spaceId: r.slice(0, SPACE_ID), itemId: r.slice(SPACE_ID + 1) } : { kind: 'unknown' };
  }
  if (s.startsWith('streak:')) return { kind: 'streak', day: rest('streak:') };
  if (s.startsWith('cards:')) return { kind: 'cards', day: rest('cards:') };
  if (s.startsWith('claim:')) return { kind: 'claim', tier: rest('claim:') };
  for (const step of ['grade80', 'grade90']) if (s.startsWith(step + ':')) return { kind: 'grade', step, key: rest(step + ':') };
  if (s.startsWith('buy:ai:')) {
    const [day, n] = rest('buy:ai:').split(':');
    return { kind: 'buyAi', day, n: Number(n) };
  }
  if (s.startsWith('buy:')) {
    const [sku, level] = rest('buy:').split(':');
    return { kind: 'buy', sku, level: Number(level) };
  }
  if (s.startsWith('admin:')) return { kind: 'admin' };
  return { kind: 'unknown' };
}

/* the record kinds whose payment may be raised in place: a session's minutes and a day's card reviews can grow */
const RAISABLE = ['session', 'cards'];

/** Whether a payment of this record kind may be raised after it is written. */
export const mayRaise = (kind) => RAISABLE.includes(kind);

/** The INSERT's `ON CONFLICT` clause: a payment already written is raised, never lowered, and only for a raisable kind. */
export const RAISE_SQL = `ON CONFLICT (user_id, source) DO UPDATE SET amount = max(buddy_ledger.amount, excluded.amount) WHERE ${
  RAISABLE.map((k) => `buddy_ledger.source GLOB '${k}:*'`).join(' OR ')}`;

// ── what the ledger owes: the payment rules on plain rows, with no D1 ─────────────────────────

/** Whether `ms` is a time a Date can hold: a bad stored row is skipped, not thrown on. */
const validTime = (ms) => Number.isFinite(ms) && Math.abs(ms) <= 8.64e15;

/**
 * Each timed session's minutes that count, filling every local day up to DAY_MINUTES in start
 * order: [{id, day, counted}]. Typed-in logs, deleted sessions, sessions from before `since`,
 * and sessions saved more than LOG_WINDOW_MS after they began count for nothing.
 */
function countSessions(rows, tz, since) {
  const live = rows
    .filter((s) => !s.manual && !s.deleted_at && validTime(s.started_at) && s.started_at >= since && s.created_at - s.started_at <= LOG_WINDOW_MS)
    .sort((a, b) => a.started_at - b.started_at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const used = new Map();
  const out = [];
  for (const s of live) {
    const day = dayOf(s.started_at, tz);
    const left = DAY_MINUTES - (used.get(day) || 0);
    const counted = Math.max(0, Math.min(left, s.study_minutes));
    used.set(day, (used.get(day) || 0) + counted);
    if (counted > 0) out.push({ id: s.id, day, counted });
  }
  return out;
}

/**
 * Coins for counted sessions: one per MINUTES_PER_COIN minutes, plus FOCUS_RATE for each Focus
 * Engine level `focusOf(id)` returns (the level when that session was first paid).
 */
function sessionAwards(counted, focusOf) {
  const pct = Math.round(FOCUS_RATE * 100);
  return counted
    .map(({ id, day, counted: m }) => ({ source: SOURCE.session(id), amount: Math.floor((Math.floor(m / MINUTES_PER_COIN) * (100 + pct * focusOf(id))) / 100), day }))
    .filter((a) => a.amount > 0);
}

/**
 * The session awards still to write (new, or raised), held so each day's `session:` rows sum to no
 * more than the day's counted minutes are worth now (`all`). A paid row never shrinks, so without
 * this a second device's earlier session arriving after a later one was paid would pay the day twice
 * (audit L3). An award with no room left is not written.
 */
function holdToDay(all, ledger, paid) {
  const allowed = {}, used = {};
  for (const a of all) allowed[a.day] = (allowed[a.day] || 0) + a.amount;
  for (const l of ledger) if (l.key.kind === 'session') used[l.day] = (used[l.day] || 0) + l.amount;
  const out = [];
  for (const a of all) {
    const was = paid.get(a.source)?.amount ?? 0;
    const more = Math.min(a.amount - was, (allowed[a.day] || 0) - (used[a.day] || 0));
    if (more <= 0) continue;
    used[a.day] = (used[a.day] || 0) + more;
    out.push({ ...a, amount: was + more });
  }
  return out;
}

/**
 * Grade bonuses not yet paid for class items: rows {key: 'c:<space>:<id>', grade}; each step of
 * GRADE_BONUS the grade has reached pays once (`grade80:<key>`, `grade90:<key>`).
 */
function gradeAwards(rows, paid, day) {
  const out = [];
  for (const r of rows) for (const g of GRADE_BONUS) {
    const source = SOURCE.grade(g.key, r.key);
    if (r.grade >= g.min && !paid.has(source)) out.push({ source, amount: g.coins, day });
  }
  return out;
}

/* an upgrade's level at time `t`, from its buy:<sku>:<level> spends: one level per spend written by then (the level in the key is not read) */
const levelAt = (ledger, sku, t) => ledger.filter((l) => l.key.kind === 'buy' && l.key.sku === sku && l.at <= t).length;

/**
 * Coins for finishes not yet paid. Rows: {key, scope: 'u'|'c', id, type, title, completed_at};
 * `key` is 'u:<id>' or 'c:<space>:<id>'. Each is dated by its completed_at clamped to [from, now],
 * so it can't be backdated past the Worker's last look. Personal finishes share
 * PERSONAL_FINISH_LIMIT a day and lecture reviews have REVIEW_FINISH_LIMIT apart from that, both
 * counted on from `used` ({day: {personal, review}}, what earlier reads already paid); class
 * finishes have no limit. Each paying finish gets FINISHER_COINS per Finisher level. Over a limit
 * the amount is 0, which still records the finish.
 */
function finishAwards(rows, { tz, from, now, used, finisher }) {
  const dated = rows
    .map((r) => ({ ...r, t: Math.min(now, Math.max(from, r.completed_at ?? now)) }))
    .sort((a, b) => a.t - b.t || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const count = Object.fromEntries(Object.entries(used).map(([d, c]) => [d, { personal: c.personal || 0, review: c.review || 0 }]));
  return dated.map((r) => {
    const day = dayOf(r.t, tz);
    const c = (count[day] ||= { personal: 0, review: 0 });
    let amount = (r.scope === 'c' && BIG_TYPES.includes(r.type) ? BIG_FINISH_COINS : FINISH_COINS) + FINISHER_COINS * finisher;
    if (r.scope === 'u') {
      /* by the id alone, as the tally of earlier reads does: a review's title can be edited (audit L13) */
      const kind = REVIEW_ID.test(r.id) ? 'review' : 'personal';
      const limit = kind === 'review' ? REVIEW_FINISH_LIMIT : PERSONAL_FINISH_LIMIT;
      if (c[kind] >= limit) amount = 0;
      else c[kind]++;
    }
    return { source: SOURCE.item(r.key), amount, day };
  });
}

/**
 * Coins for card reviews: per day, one per REVIEWS_PER_COIN reviews, at most CARD_COIN_CAP plus
 * one per Card Foundry level (`foundryOf(day)`, the level when that day was first paid).
 */
function cardAwards(reviewsByDay, foundryOf) {
  return Object.entries(reviewsByDay)
    .map(([day, n]) => ({ source: SOURCE.cards(day), amount: Math.min(CARD_COIN_CAP + foundryOf(day), Math.floor(n / REVIEWS_PER_COIN)), day }))
    .filter((a) => a.amount > 0);
}

/**
 * The streak from `fromDay` to `today`: a day with STREAK_MINUTES or more (or STREAK_REVIEWS card reviews) extends it and pays
 * min(STREAK_MAX, STREAK_COINS × length); a past day under it resets the run. Today counts once
 * it qualifies and, while it doesn't yet, leaves the run standing. Returns {awards, streak}.
 */
function streakAwards(minutesByDay, fromDay, today, reviewsByDay) {
  const awards = [];
  let run = 0;
  for (let day = fromDay; day <= today; day = addDays(day, 1)) {
    if ((minutesByDay[day] || 0) >= STREAK_MINUTES || (reviewsByDay[day] || 0) >= STREAK_REVIEWS) {
      run++;
      awards.push({ source: SOURCE.streak(day), amount: Math.min(STREAK_MAX, STREAK_COINS * run), day });
    } else if (day !== today) {
      run = 0;
    }
  }
  return { awards, streak: run };
}

/**
 * Everything the ledger owes, from the rows reconcile reads and the settings row: `pay` is the
 * payments still to write ([{source, amount, day}], new or raised), each written at most once
 * however often this runs. Also answers what the state is worked out from: `counted` minutes,
 * `minutesByDay`, `reviewsByDay`, `cardsByDay` (distinct cards a day), the `streak`, and the
 * `finished` items ({...row, scope, key}).
 */
export function owed({ settings: s, now, sessions, personal, marks, grades, reviews, owned, ledger: rows }) {
  const tz = s.tz, today = dayOf(now, tz);
  const ledger = rows.map((l) => ({ ...l, key: parseSource(l.source) }));
  const paid = new Map(ledger.map((l) => [l.source, l]));

  /* sessions: XP counts every timed minute since `since`; coins only from when gameplay was last turned on */
  const counted = countSessions(sessions, tz, s.since);
  const startedOf = new Map(sessions.map((x) => [x.id, x.started_at]));
  /* Focus Engine at the level it had when each session was first paid, so buying it never re-pays old sessions */
  const focusOf = (id) => levelAt(ledger, 'focus', paid.get(SOURCE.session(id))?.at ?? now);
  const sessionAll = sessionAwards(counted.filter((c) => startedOf.get(c.id) >= s.on_at), focusOf);
  const sessionPay = holdToDay(sessionAll, ledger, paid);

  /* finishes not yet recorded; one finished while gameplay was off never pays */
  const finished = [
    ...personal.map((r) => ({ ...r, scope: 'u', key: 'u:' + r.id })),
    ...marks.map((r) => ({ ...r, scope: 'c', key: `c:${r.space_id}:${r.id}` })),
  ];
  /* a finish is paid once per item, whatever scope it is in now: converting a course, absorbing, sharing or leaving
     with a copy moves an item to a new key, and must not pay it again (audit L1, L2) */
  const paidIds = new Set(), personalIds = new Set();
  const used = {};
  for (const { key, amount, day } of ledger) {
    if (key.kind !== 'item') continue;
    paidIds.add(key.itemId);
    if (key.scope !== 'u') continue;
    personalIds.add(key.itemId);
    /* the day's personal finishes and reviews earlier reads paid, for the limits */
    if (amount > 0) (used[day] ||= { personal: 0, review: 0 })[REVIEW_ID.test(key.itemId) ? 'review' : 'personal']++;
  }
  const fresh = finished.filter((r) => !paidIds.has(r.id) && !(r.completed_at != null && r.completed_at < s.on_at));
  const finisher = owned.find((o) => o.sku === 'finisher')?.level ?? 0;
  const finishPay = finishAwards(fresh, { tz, from: Math.max(s.reconciled_at, s.on_at), now, used, finisher });
  /* a grade an item brought with it from your own list pays no class bonus: a personal item's grade pays nothing */
  const gradePay = gradeAwards(grades.filter((g) => !personalIds.has(g.id)).map((g) => ({ key: `c:${g.space_id}:${g.id}`, grade: g.grade })), paid, today);

  /* the streak runs from `since`; its coins only for days from when gameplay was last turned on */
  const minutesByDay = {};
  for (const c of counted) minutesByDay[c.day] = (minutesByDay[c.day] || 0) + c.counted;
  const onDay = dayOf(s.on_at, tz);
  /* card reviews: coins per day (only those made while gameplay was on), the streak, and the distinct cards a day */
  const reviewsByDay = {}, paidReviews = {}, cardsByDay = {};
  for (const r of reviews) {
    reviewsByDay[r.day] = (reviewsByDay[r.day] || 0) + 1;
    if (r.at >= s.on_at) paidReviews[r.day] = (paidReviews[r.day] || 0) + 1;
    (cardsByDay[r.day] ||= new Set()).add(r.card_ref);
  }
  const foundryOf = (day) => levelAt(ledger, 'foundry', paid.get(SOURCE.cards(day))?.at ?? now);
  /* a day of cards is paid once, and raised when more reviews come in that day */
  const cardPay = cardAwards(paidReviews, foundryOf).filter((a) => !paid.has(a.source) || paid.get(a.source).amount < a.amount);
  const { awards: streakAll, streak } = streakAwards(minutesByDay, dayOf(s.since, tz), today, reviewsByDay);
  /* only days after the newest one paid: a save from another zone re-dates the same study, and would pay it again (audit L11) */
  const lastStreak = ledger.reduce((d, l) => (l.key.kind === 'streak' && l.key.day > d ? l.key.day : d), '');
  const streakPay = streakAll.filter((a) => a.day >= onDay && a.day > lastStreak && !paid.has(a.source));

  return { pay: [...sessionPay, ...finishPay, ...gradePay, ...cardPay, ...streakPay], counted, minutesByDay, reviewsByDay, cardsByDay, streak, finished };
}

/** The one INSERT that writes `pay` at time `now` (raising a raisable payment already there), or null when there is nothing to pay. */
export const payStmt = (db, userId, pay, now) => (pay.length
  ? db.prepare(`INSERT INTO buddy_ledger (user_id, source, kind, amount, day, at)
      SELECT ?1, json_extract(value, '$.source'), 'earn', json_extract(value, '$.amount'), json_extract(value, '$.day'), ?2 FROM json_each(?3) WHERE true
      ${RAISE_SQL}`).bind(userId, now, JSON.stringify(pay))
  : null);

/** The ids of the items whose finish paid coins (XP's paid finishes), by item id whatever its scope. */
export function paidItemIds(rows) {
  const out = new Set();
  for (const r of rows) {
    const k = parseSource(r.source);
    if (k.kind === 'item' && r.amount > 0) out.add(k.itemId);
  }
  return out;
}

/** The tiers whose reward has been claimed. */
export function claimedTiers(rows) {
  const out = new Set();
  for (const r of rows) {
    const k = parseSource(r.source);
    if (k.kind === 'claim') out.add(k.tier);
  }
  return out;
}

// ── the writes and reads of the ledger's rows, so no other file holds SQL on `buddy_ledger` ─────

/** The ledger's rows, `{source, amount, day, at}`; `newestFirst` orders them by `at` (latest first), then source. */
export const ledgerRowsStmt = (db, userId, { newestFirst = false } = {}) =>
  db.prepare(`SELECT source, amount, day, at FROM buddy_ledger WHERE user_id = ?${newestFirst ? ' ORDER BY at DESC, source' : ''}`).bind(userId);

/** The coins in the ledger: `SELECT` of `{coins}`. */
export const balanceStmt = (db, userId) => db.prepare('SELECT COALESCE(SUM(amount), 0) AS coins FROM buddy_ledger WHERE user_id = ?').bind(userId);

/**
 * The extra condition for buying today's `level`-th AI use: it is the next one bought today. For `spendStmt`'s `also`.
 * (Its binds start at ?6, after the five `spendStmt` binds.)
 */
export const nextAiBuy = (day, level) => ({
  sql: 'AND (SELECT count(*) FROM buddy_ledger WHERE user_id = ?1 AND source GLOB ?6) = ?7 - 1',
  binds: [SOURCE.buyAi(day, '*'), level],
});

/** How many extra AI uses were bought on `day`. */
export const aiBoughtOn = async (db, userId, day) =>
  (await db.prepare('SELECT count(*) AS n FROM buddy_ledger WHERE user_id = ? AND source GLOB ?').bind(userId, SOURCE.buyAi(day, '*')).first())?.n ?? 0;

/**
 * The extra AI uses bought: `n` on `day`, and `counted` on `day` or, while a window is live, since it `began`
 * (or on its `beganDay`). `began` and `beganDay` are null with no window.
 */
export async function aiExtrasBought(db, userId, { day, began, beganDay }) {
  const row = await db.prepare(`SELECT COALESCE(SUM(day = ?2), 0) AS n, COALESCE(SUM(day = ?2 OR (?3 IS NOT NULL AND (at >= ?3 OR day = ?4))), 0) AS counted
    FROM buddy_ledger WHERE user_id = ?1 AND source GLOB 'buy:ai:*'`).bind(userId, day, began, beganDay).first();
  return { n: row?.n ?? 0, counted: row?.counted ?? 0 };
}

/**
 * The guarded spend: one INSERT that writes a `cost` spend under `source` only while the balance covers it and
 * `also` ({sql, binds}, an `AND ...`) holds. Binds ?1-?5 are fixed (userId, source, cost, day, now); `also`'s binds start at ?6. A source already written is left alone,
 * so a second tap writes nothing.
 */
export const spendStmt = (db, userId, { source, cost, day, now, also }) => db.prepare(`INSERT INTO buddy_ledger (user_id, source, kind, amount, day, at)
    SELECT ?1, ?2, 'spend', -?3, ?4, ?5
    WHERE (SELECT COALESCE(SUM(amount), 0) FROM buddy_ledger WHERE user_id = ?1) >= ?3
      ${also?.sql ?? ''}
    ON CONFLICT (user_id, source) DO NOTHING`).bind(userId, source, cost, day, now, ...(also?.binds ?? []));

/** The admin's coin grant: an earn row under a fresh `SOURCE.admin` key. */
export const grantStmt = (db, userId, coins, day, now) => db.prepare("INSERT INTO buddy_ledger (user_id, source, kind, amount, day, at) VALUES (?, ?, 'earn', ?, ?, ?)")
  .bind(userId, SOURCE.admin(now, crypto.randomUUID().slice(0, 8)), coins, day, now);

/** A tier's reward, claimed once: a second claim writes nothing. */
export const claimStmt = (db, userId, tier, reward, day, now) => db.prepare("INSERT INTO buddy_ledger (user_id, source, kind, amount, day, at) VALUES (?, ?, 'earn', ?, ?, ?) ON CONFLICT (user_id, source) DO NOTHING")
  .bind(userId, SOURCE.claim(tier), reward, day, now);

/** The SQL test that a ledger row for `source` exists, for a statement that follows a spend (`?1` is the user). */
export const spentExists = (n) => `EXISTS (SELECT 1 FROM buddy_ledger WHERE user_id = ?1 AND source = ?${n})`;
