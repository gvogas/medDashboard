// The Buddy ledger's source keys: the only place that builds or reads the text in a `buddy_ledger` row's
// `source`. Each payment is keyed by its source key, so nothing pays twice; the formats here are the ones
// already stored, so they must not change.

import { localNow } from './push.js';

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
