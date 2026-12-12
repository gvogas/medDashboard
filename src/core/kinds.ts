// One description per record kind. The store, sync, the API client and the backup read from
// here, so a new kind is described once. Relative `.ts` imports only, so `node --test` loads it.
import { normalizeItem, normalizeCourse, normalizeQuote, normalizeStudySession, normalizeAchievement, normalizeMark, normalizeSpacePref, normalizeDeck, normalizeCard, normalizeCardState, normalizeCardReview } from './model.ts';
import { parseKey, type SharedCardStore, type SharedStore } from './shared.ts';
import type { PendingOp, Row } from './db.ts';
import type { Raw, RawCourse, RawItem } from './model.ts';
import type { Card, Deck, SharedCard, SharedCourse, SharedDeck, SharedItem } from './types.ts';

/**
 * Every record kind, each in its own object store. `normalize` turns whatever was stored or
 * downloaded into the row; `shared` is the store a space's rows of the kind go to; `rank` is
 * the put's place in an upload (0 first; a delete of a rank 0 kind goes last, at 3); `earns`
 * says whether an uploaded row pays the Study Buddy; `backup` is where the backup file puts it.
 */
export const KINDS = {
  courses: { normalize: normalizeCourse, shared: 'shared_courses', rank: 0, earns: false, backup: { section: 'personal', key: 'courses' } },
  items: { normalize: normalizeItem, shared: 'shared_items', rank: 1, earns: true, backup: { section: 'personal', key: 'items' } },
  quotes: { normalize: normalizeQuote, shared: null, rank: 1, earns: false, backup: { section: 'personal', key: 'quotes' } },
  study_sessions: { normalize: normalizeStudySession, shared: null, rank: 1, earns: true, backup: { section: 'personal', key: 'studySessions' } },
  achievements: { normalize: normalizeAchievement, shared: null, rank: 1, earns: false, backup: { section: 'personal', key: 'achievements' } },
  marks: { normalize: normalizeMark, shared: null, rank: 2, earns: true, backup: { section: 'space', key: 'marks' } },
  space_prefs: { normalize: normalizeSpacePref, shared: null, rank: 2, earns: false, backup: { section: 'space', key: 'prefs' } },
  decks: { normalize: normalizeDeck, shared: 'shared_decks', rank: 0, earns: false, backup: { section: 'personal', key: 'decks' } },
  cards: { normalize: normalizeCard, shared: 'shared_cards', rank: 1, earns: false, backup: { section: 'personal', key: 'cards' } },
  card_state: { normalize: normalizeCardState, shared: null, rank: 2, earns: false, backup: { section: 'personal', key: 'cardState' } },
  card_reviews: { normalize: normalizeCardReview, shared: null, rank: 2, earns: true, backup: { section: 'personal', key: 'cardReviews' } },
} as const satisfies Record<string, {
  normalize: (raw: never) => { id: string };
  shared: SharedStore | SharedCardStore | null;
  rank: 0 | 1 | 2;
  earns: boolean;
  backup: { section: 'personal' | 'space'; key: string };
}>;

/** The kinds of row the store keeps, each in its own object store. */
export type Kind = keyof typeof KINDS;
/** What each kind's normalizer takes. */
export type RawOf = { [K in Kind]: Parameters<(typeof KINDS)[K]['normalize']>[0] };
/** Every kind, in the order the backup and the store list them. */
export const KIND_LIST = Object.keys(KINDS) as Kind[];

/* A shared row keeps its scope, who last wrote it and, for an item, the team's fields. */
const sharedCourse = (r: Row): SharedCourse => ({ ...normalizeCourse(r as unknown as RawCourse), scope: r.scope as string, updatedBy: (r.updatedBy as string | null) ?? null });
const sharedItem = (r: Row): SharedItem => ({
  ...normalizeItem(r as unknown as RawItem), scope: r.scope as string, updatedBy: (r.updatedBy as string | null) ?? null,
  assignees: Array.isArray(r.assignees) ? r.assignees as string[] : [], completedBy: (r.completedBy as string | null) ?? null,
  deletedAt: typeof r.deletedAt === 'number' ? r.deletedAt : null,
});
const sharedDeck = (r: Row): SharedDeck => ({ ...normalizeDeck(r as unknown as Raw<Deck>), scope: r.scope as string });
const sharedCard = (r: Row): SharedCard => ({ ...normalizeCard(r as unknown as Raw<Card>), scope: r.scope as string });

/**
 * Each shared store: the kind it holds, whether you write to it (so an edit can be pending),
 * whether a class's removed row stays as a tombstone for you to keep or dismiss (spec §13),
 * and how a row of it is read.
 */
/* shared_decks ranks like decks (0) through `kind`, though nothing can be pending on it: it is not writable. */
export const SHARED = {
  shared_courses: { kind: 'courses', writable: true, keepsClassTombstones: false, normalize: sharedCourse },
  shared_items: { kind: 'items', writable: true, keepsClassTombstones: true, normalize: sharedItem },
  shared_decks: { kind: 'decks', writable: false, keepsClassTombstones: false, normalize: sharedDeck },
  shared_cards: { kind: 'cards', writable: false, keepsClassTombstones: false, normalize: sharedCard },
} as const satisfies Record<SharedStore | SharedCardStore, {
  kind: Kind; writable: boolean; keepsClassTombstones: boolean; normalize: (row: Row) => { id: string; scope: string };
}>;

/** Every shared store: wiped and revoked together. */
export const SHARED_STORES = Object.keys(SHARED) as (SharedStore | SharedCardStore)[];

const isKind = (s: string): s is Kind => Object.hasOwn(KINDS, s);
const isShared = (s: string): s is SharedStore | SharedCardStore => Object.hasOwn(SHARED, s);

/** The kind a pending key names: a shared key's kind is its store's (`shared_courses:` is `courses`). Null for the profile. */
export function kindOfKey(key: string): Kind | null {
  const { store } = parseKey(key);
  return isShared(store) ? SHARED[store].kind : isKind(store) ? store : null;
}

/**
 * The place of an edit in an upload (spec §6): course and deck puts 0, then items and cards 1,
 * then your marks, prefs and card schedules and reviews 2 (a mark on an item made offline needs
 * the item first), then course and deck deletes 3. The profile goes with the 1s.
 */
export function uploadRank(op: PendingOp): 0 | 1 | 2 | 3 {
  const kind = kindOfKey(op.key);
  if (!kind) return 1;
  const rank = KINDS[kind].rank;
  return rank === 0 && op.op !== 'put' ? 3 : rank;
}

/** Whether the upload of this edit pays the Study Buddy: a row of your own that counts (a shared row's edit does not). */
export function earns(op: PendingOp): boolean {
  const { store } = parseKey(op.key);
  return isKind(store) && KINDS[store].earns;
}
