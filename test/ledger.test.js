import { env } from 'cloudflare:test';
import { describe, it, expect } from 'vitest';
import { SOURCE, parseSource, mayRaise, RAISE_SQL, dayOf, owed, paidItemIds, claimedTiers, spendStmt, grantStmt, claimStmt, balanceStmt, aiExtrasBought } from '../worker/ledger.js';
import { createUser } from './helpers.js';

describe('ledger source keys', () => {
  it('round-trips every builder', () => {
    expect(parseSource(SOURCE.session('s1'))).toEqual({ kind: 'session', id: 's1' });
    expect(parseSource(SOURCE.item('u:r-x'))).toEqual({ kind: 'item', scope: 'u', itemId: 'r-x' });
    expect(parseSource(SOURCE.item('c:abcdefghijkl:a:b'))).toEqual({ kind: 'item', scope: 'c', spaceId: 'abcdefghijkl', itemId: 'a:b' });
    expect(parseSource(SOURCE.streak('2026-12-11'))).toEqual({ kind: 'streak', day: '2026-12-11' });
    expect(parseSource(SOURCE.cards('2026-12-11'))).toEqual({ kind: 'cards', day: '2026-12-11' });
    expect(parseSource(SOURCE.claim('t3'))).toEqual({ kind: 'claim', tier: 't3' });
    expect(parseSource(SOURCE.grade('grade80', 'c:abcdefghijkl:x'))).toEqual({ kind: 'grade', step: 'grade80', key: 'c:abcdefghijkl:x' });
    expect(parseSource(SOURCE.grade('grade90', 'c:abcdefghijkl:x'))).toEqual({ kind: 'grade', step: 'grade90', key: 'c:abcdefghijkl:x' });
    expect(parseSource(SOURCE.buy('foundry', 2))).toEqual({ kind: 'buy', sku: 'foundry', level: 2 });
    expect(parseSource(SOURCE.buyAi('2026-12-11', 3))).toEqual({ kind: 'buyAi', day: '2026-12-11', n: 3 });
    expect(parseSource(SOURCE.admin(1700000000000, 'ab12cd34'))).toEqual({ kind: 'admin' });
  });

  it('keeps the stored formats', () => {
    expect(SOURCE.session('s1')).toBe('session:s1');
    expect(SOURCE.item('u:x')).toBe('item:u:x');
    expect(SOURCE.streak('d')).toBe('streak:d');
    expect(SOURCE.cards('d')).toBe('cards:d');
    expect(SOURCE.claim('t')).toBe('claim:t');
    expect(SOURCE.grade('grade80', 'k')).toBe('grade80:k');
    expect(SOURCE.buy('foundry', 2)).toBe('buy:foundry:2');
    expect(SOURCE.buyAi('d', 1)).toBe('buy:ai:d:1');
    expect(SOURCE.admin(5, 'n')).toBe('admin:5:n');
  });

  it('reads an item id that holds colons, split by the 12-character space id', () => {
    expect(parseSource('item:c:abcdefghijkl:a:b:c')).toEqual({ kind: 'item', scope: 'c', spaceId: 'abcdefghijkl', itemId: 'a:b:c' });
    expect(parseSource('item:u:r-x').itemId).toBe('r-x');
  });

  it('calls anything else unknown', () => {
    expect(parseSource('nope:1')).toEqual({ kind: 'unknown' });
    expect(parseSource('item:z:1')).toEqual({ kind: 'unknown' });
    expect(parseSource('item:c:short:x')).toEqual({ kind: 'unknown' });
  });

  it('lets only a session and a cards payment be raised', () => {
    expect(mayRaise('session') && mayRaise('cards')).toBe(true);
    expect(mayRaise('item') || mayRaise('streak') || mayRaise('buy')).toBe(false);
  });

  it('builds the raise clause with a GLOB for exactly session:* and cards:*', () => {
    expect(RAISE_SQL.match(/GLOB '[^']*'/g)).toEqual(["GLOB 'session:*'", "GLOB 'cards:*'"]);
    expect(RAISE_SQL).toContain('ON CONFLICT (user_id, source) DO UPDATE SET amount = max(buddy_ledger.amount, excluded.amount) WHERE ');
  });

  it('names the local day of a time', () => {
    expect(dayOf(Date.UTC(2026, 11, 11, 12), 'UTC')).toBe('2026-12-11');
  });
});

// `owed`: every payment rule on plain rows, as reads() returns them. Each case also checks that running
// owed again, with the first run's payments written to the ledger, pays nothing.
describe('owed', () => {
  const H = 3_600_000, MIN = 60_000;
  const T = Date.UTC(2026, 10, 2, 12);                  /* 2026-11-02 12:00 UTC */
  const DAY = '2026-11-02';
  const SP = 'abcdefghijkl';                            /* a class's 12-character space id */
  const sess = (id, startedAt, minutes, more = {}) => ({ id, started_at: startedAt, study_minutes: minutes, manual: 0, created_at: startedAt + minutes * MIN, deleted_at: null, ...more });
  const task = (id, more = {}) => ({ id, type: 'task', title: id, completed_at: T, ...more });
  const mark = (id, more = {}) => ({ space_id: SP, id, type: 'task', title: id, completed_at: T, ...more });
  const row = (source, amount, day = DAY, at = T - H) => ({ source, amount, day, at });
  const input = (more = {}) => ({
    now: T, sessions: [], personal: [], marks: [], grades: [], reviews: [], owned: [], ledger: [],
    ...more,
    settings: { tz: 'UTC', since: 0, on_at: 0, reconciled_at: T - H, ...more.settings },
  });
  /* the ledger after `pay` is written at `now`, as D1 writes it: a new source is a new row; a raisable kind updates the row
     in place, keeping its `at` and taking the larger amount; any other repeated source leaves the row as it is (DO NOTHING) */
  const written = (ledger, pay, now) => {
    const out = ledger.map((l) => ({ ...l }));
    for (const p of pay) {
      const was = out.find((l) => l.source === p.source);
      if (was) { if (mayRaise(parseSource(p.source).kind)) was.amount = Math.max(was.amount, p.amount); }
      else out.push({ ...p, at: now });
    }
    return out;
  };
  /* owed, checked to pay nothing more once its payments are in the ledger */
  const run = (x) => {
    const a = owed(x);
    expect(owed({ ...x, ledger: written(x.ledger, a.pay, x.now) }).pay).toEqual([]);
    return a;
  };
  const amounts = (a) => Object.fromEntries(a.pay.map((p) => [p.source, p.amount]));
  /* the payments of one record kind, by the source key's prefix */
  const only = (a, prefix) => a.pay.filter((p) => p.source.startsWith(prefix));

  describe('sessions', () => {
    it('counts timed minutes only, at most 240 a day across sessions, in start order', () => {
      const a = run(input({ sessions: [sess('a', T, 200), sess('b', T + 4 * H, 100), sess('m', T, 60, { manual: 1 }), sess('d', T, 30, { deleted_at: T + H })], now: T + 6 * H }));
      expect(a.counted).toEqual([{ id: 'a', day: DAY, counted: 200 }, { id: 'b', day: DAY, counted: 40 }]);
      expect(a.minutesByDay).toEqual({ [DAY]: 240 });
      expect(amounts(a)).toMatchObject({ 'session:a': 40, 'session:b': 8 });
    });
    it('ignores sessions before `since` and sessions saved more than 48 h after they began', () => {
      const a = run(input({ sessions: [sess('old', T - H, 30), sess('late', T, 30, { created_at: T + 49 * H })], settings: { since: T } }));
      expect(a.counted).toEqual([]);
      expect(a.pay).toEqual([]);
    });
    it('skips a stored row whose start cannot be a date, so one bad row cannot fail the page', () => {
      const a = run(input({ sessions: [sess('bad', 8.7e15, 30, { created_at: 8.7e15 }), sess('nan', NaN, 30), sess('ok', T, 30)] }));
      expect(a.counted).toEqual([{ id: 'ok', day: DAY, counted: 30 }]);
    });
    it('splits days in the stored zone', () => {
      const late = Date.UTC(2026, 10, 3, 3);             /* 22:00 on 11-02 in Toronto */
      expect(run(input({ sessions: [sess('t', late, 30)], now: late + H, settings: { tz: 'America/Toronto' } })).counted[0].day).toBe(DAY);
    });
    it('splits the 240-minute day at local midnight, not UTC midnight (Pacific/Auckland)', () => {
      /* 22:00 and 00:30 New Zealand time: 09:00 and 11:30 UTC on the same UTC day */
      const rows = [sess('late', Date.parse('2026-11-02T09:00:00Z'), 200), sess('early', Date.parse('2026-11-02T11:30:00Z'), 200)];
      const nz = run(input({ sessions: rows, now: T + H, settings: { tz: 'Pacific/Auckland' } }));
      expect(nz.counted).toEqual([{ id: 'late', day: '2026-11-02', counted: 200 }, { id: 'early', day: '2026-11-03', counted: 200 }]);
      /* in UTC both fall on one day, and the second is cut to 40 */
      expect(run(input({ sessions: rows, now: T + H })).counted.map((c) => c.counted)).toEqual([200, 40]);
    });
    it('pays a coin per 5 counted minutes, and nothing under 5', () => {
      expect(only(run(input({ sessions: [sess('a', T - H, 47)] })), 'session:')).toEqual([{ source: 'session:a', amount: 9, day: DAY }]);
      expect(run(input({ sessions: [sess('b', T - H, 4)] })).pay).toEqual([]);
    });
    it('counts a session from before on_at for minutes, but pays it nothing', () => {
      const a = run(input({ sessions: [sess('a', T - 2 * H, 30)], settings: { on_at: T - H } }));
      expect(a.counted).toEqual([{ id: 'a', day: DAY, counted: 30 }]);
      expect(only(a, 'session:')).toEqual([]);
    });
    it("holds a day's session coins to the day's worth in either arrival order", () => {
      const a = sess('a', T - 3 * H, 200), b = sess('b', T + H, 100);
      const later = { now: T + 3 * H };
      /* b (later) paid first, alone: 100 minutes, 20 coins; then a arrives from another device */
      const bFirst = run(input({ ...later, sessions: [a, b], ledger: [row('session:b', 20)] }));
      expect(only(bFirst, 'session:')).toEqual([{ source: 'session:a', amount: 28, day: DAY }]);
      /* a paid first: 40 coins; then b arrives, cut to its 40 counted minutes */
      const aFirst = run(input({ ...later, sessions: [a, b], ledger: [row('session:a', 40)] }));
      expect(only(aFirst, 'session:')).toEqual([{ source: 'session:b', amount: 8, day: DAY }]);
      /* the day comes to 48 either way: what the ledger held, plus what this run pays */
      const day = (held, a) => held + only(a, 'session:').reduce((n, p) => n + p.amount, 0);
      expect([day(20, bFirst), day(40, aFirst)]).toEqual([48, 48]);
    });
    it('raises a session that grew, never lowers one', () => {
      expect(only(run(input({ sessions: [sess('a', T - H, 47)], ledger: [row('session:a', 6)] })), 'session:')).toEqual([{ source: 'session:a', amount: 9, day: DAY }]);
      expect(only(run(input({ sessions: [sess('a', T - H, 20)], ledger: [row('session:a', 6)] })), 'session:')).toEqual([]);
    });
    it('Focus Engine: +20% a level on the coins, rounded down', () => {
      const focus = (n) => Array.from({ length: n }, (_, i) => row(`buy:focus:${i + 1}`, -10, DAY, T - 2 * H));
      expect(run(input({ sessions: [sess('a', T - H, 47)], ledger: focus(1) })).pay[0].amount).toBe(10);   /* 9 × 1.2 = 10.8 */
      expect(run(input({ sessions: [sess('a', T - H, 47)], ledger: focus(5) })).pay[0].amount).toBe(18);   /* 9 × 2 */
    });
    it('a level counts from the spend that bought it, so buying Focus never re-pays an old session', () => {
      /* session a was first paid at 15, between the first level (10) and the second (20); b on another day is new */
      const ledger = [row('buy:focus:1', -1, DAY, 10), row('buy:focus:2', -1, DAY, 20), row('buy:finisher:1', -1, DAY, 5), row('session:a', 7, DAY, 15)];
      const a = run(input({ sessions: [sess('a', T - H, 47), sess('b', T - 25 * H, 47)], ledger }));
      expect(only(a, 'session:').map((p) => [p.source, p.amount])).toEqual([['session:b', 12], ['session:a', 10]]);   /* level 1: 9 × 1.2; level 2: 9 × 1.4 */
    });
    it('a session first paid at the very time of a spend has that level; one paid before any spend has none', () => {
      /* both have grown to 47 minutes (9 coins at level 0) since they were first paid, each on its own day */
      const ledger = [row('buy:focus:1', -1, DAY, 10), row('session:at', 1, '2026-10-31', 10), row('session:before', 1, '2026-10-30', 5)];
      const a = run(input({ sessions: [sess('at', T - 49 * H, 47), sess('before', T - 73 * H, 47)], ledger }));
      expect(only(a, 'session:').map((p) => [p.source, p.amount])).toEqual([['session:before', 9], ['session:at', 10]]);   /* level 0: 9; level 1: 9 × 1.2 */
    });
  });

  describe('finishes', () => {
    it('a finish pays once per item when it moves from u: to c:', () => {
      expect(run(input({ marks: [mark('x')], ledger: [row('item:u:x', 5)] })).pay).toEqual([]);
      /* and back again; and a finish that paid 0 over a limit is still recorded */
      expect(run(input({ personal: [task('y')], ledger: [row(`item:c:${SP}:y`, 5)] })).pay).toEqual([]);
      expect(run(input({ marks: [mark('z')], ledger: [row('item:u:z', 0)] })).pay).toEqual([]);
      expect(run(input({ marks: [mark('w')] })).pay).toEqual([{ source: `item:c:${SP}:w`, amount: 5, day: DAY }]);
    });
    it('orders by finish time; over 5 personal finishes a day writes 0; class finishes have no limit and pay 15 for an exam', () => {
      const personal = ['t1', 't2', 't3', 't4', 't5', 't6'].map((id, i) => task(id, { completed_at: T - (6 - i) * MIN }));
      personal.push(task('e1', { type: 'exam' }));                         /* a personal exam shares the 5, and pays 5 */
      const a = run(input({ personal, marks: [mark('x1', { type: 'exam' })] }));
      expect(a.pay.filter((p) => p.amount > 0).map((p) => p.source)).toEqual(['item:u:t1', 'item:u:t2', 'item:u:t3', 'item:u:t4', 'item:u:t5', `item:c:${SP}:x1`]);
      expect(amounts(a)[`item:c:${SP}:x1`]).toBe(15);
      expect(a.pay.filter((p) => p.amount === 0).map((p) => p.source)).toEqual(['item:u:t6', 'item:u:e1']);
    });
    it('personal finishes stop at PERSONAL_FINISH_LIMIT a day and reviews have their own REVIEW_FINISH_LIMIT', () => {
      /* five personal finishes already paid today; a sixth pays 0; reviews still have their 4 */
      const ledger = [1, 2, 3, 4, 5].map((n) => row('item:u:p' + n, 5));
      const rv = (n) => task('rvabc' + n, { title: `Review 1/4 · PHARM Lecture Mon ${n} Sep`, completed_at: T - (9 - n) * MIN });
      const a = run(input({ personal: [task('t7'), ...[1, 2, 3, 4, 5].map(rv)], ledger }));
      expect(a.pay.map((p) => [p.source, p.amount])).toEqual([
        ['item:u:rvabc1', 5], ['item:u:rvabc2', 5], ['item:u:rvabc3', 5], ['item:u:rvabc4', 5], ['item:u:rvabc5', 0], ['item:u:t7', 0]]);
    });
    it('counts on from paid finishes only: one recorded at 0 does not use up the day', () => {
      const ledger = [1, 2, 3, 4, 5].map((n) => row('item:u:p' + n, 0));
      expect(run(input({ personal: [task('t7')], ledger })).pay).toEqual([{ source: 'item:u:t7', amount: 5, day: DAY }]);
    });
    it('knows a lecture review by its id alone, so an edited title cannot double the day (audit L13)', () => {
      const ledger = [1, 2, 3, 4, 5].map((n) => row('item:u:p' + n, 5));
      const rv = (n) => task('rvabc' + n, { title: 'My own words ' + n, completed_at: T - (9 - n) * MIN });
      expect(run(input({ personal: [1, 2, 3, 4, 5].map(rv), ledger })).pay.map((p) => p.amount)).toEqual([5, 5, 5, 5, 0]);
    });
    it('dates a finish no earlier than the last look (or on_at) and no later than now', () => {
      for (const completed_at of [T - 30 * 24 * H, T + 30 * 24 * H, null]) {
        expect(run(input({ personal: [task('t', { completed_at })] })).pay[0].day).toBe(DAY);
      }
      /* the last look is the floor: from a look two days back, an old finish dates to then */
      expect(run(input({ personal: [task('t', { completed_at: T - 30 * 24 * H })], settings: { reconciled_at: T - 48 * H } })).pay[0].day).toBe('2026-10-31');
    });
    it('a finish completed before on_at never pays', () => {
      const a = run(input({ personal: [task('old', { completed_at: T - 2 * H }), task('open', { completed_at: null })], marks: [mark('cold', { completed_at: T - 2 * H })], settings: { on_at: T - H } }));
      expect(a.pay).toEqual([{ source: 'item:u:open', amount: 5, day: DAY }]);
      expect(a.finished.map((r) => r.key)).toEqual(['u:old', 'u:open', `c:${SP}:cold`]);
    });
    it('Finisher adds to paying finishes only', () => {
      const personal = Array.from({ length: 6 }, (_, i) => task('t' + i));
      expect(run(input({ personal, owned: [{ sku: 'finisher', level: 2 }] })).pay.map((p) => p.amount)).toEqual([9, 9, 9, 9, 9, 0]);
    });
  });

  describe('grades', () => {
    it('pays each step once', () => {
      const grades = [{ space_id: SP, id: '1', grade: 92 }, { space_id: SP, id: '2', grade: 81 }, { space_id: SP, id: '3', grade: 79.9 }];
      expect(run(input({ grades, ledger: [row(`grade80:c:${SP}:1`, 10)] })).pay.map((p) => [p.source, p.amount]))
        .toEqual([[`grade90:c:${SP}:1`, 15], [`grade80:c:${SP}:2`, 10]]);
    });
    it('a grade an item brought from your own list pays nothing', () => {
      const grades = [{ space_id: SP, id: 'x', grade: 95 }, { space_id: SP, id: 'y', grade: 85 }];
      expect(run(input({ grades, ledger: [row('item:u:x', 5)] })).pay).toEqual([{ source: `grade80:c:${SP}:y`, amount: 10, day: DAY }]);
    });
  });

  describe('cards and the streak', () => {
    const reviews = (n, { day = DAY, at = T - H, cards = n } = {}) => Array.from({ length: n }, (_, i) => ({ card_ref: 'k' + (i % cards), day, at }));
    it('caps card coins at 10 a day plus one per Card Foundry level; under 10 reviews pays nothing', () => {
      expect(amounts(run(input({ reviews: reviews(250) })))['cards:' + DAY]).toBe(10);
      const foundry = [1, 2, 3].map((n) => row('buy:foundry:' + n, -1, DAY, T - 2 * H));
      expect(amounts(run(input({ reviews: reviews(250), ledger: foundry })))['cards:' + DAY]).toBe(13);
      expect(run(input({ reviews: reviews(9) })).pay).toEqual([]);
    });
    it('raises a day of cards that grew, and only then', () => {
      expect(amounts(run(input({ reviews: reviews(35), ledger: [row('cards:' + DAY, 1), row('streak:' + DAY, 2)] })))).toEqual({ ['cards:' + DAY]: 3 });
      expect(run(input({ reviews: reviews(35), ledger: [row('cards:' + DAY, 3), row('streak:' + DAY, 2)] })).pay).toEqual([]);
    });
    it('reviews made while gameplay was off pay nothing, but the day still counts for the streak', () => {
      const a = run(input({ reviews: reviews(20), settings: { on_at: T + 24 * H } }));
      expect(a.pay).toEqual([]);
      expect(a.streak).toBe(1);
      expect(a.reviewsByDay).toEqual({ [DAY]: 20 });
    });
    it('answers the distinct cards reviewed each day', () => {
      expect(run(input({ reviews: reviews(4, { cards: 3 }) })).cardsByDay[DAY].size).toBe(3);
    });
    it('pays 2 per streak day, at most 20; a past day under 15 minutes resets it', () => {
      const at = (d) => Date.parse(d + 'T08:00:00Z');
      const sessions = [sess('a', at('2026-10-30'), 15), sess('b', at('2026-10-31'), 20), sess('c', at('2026-11-01'), 5), sess('d', at(DAY), 30)];
      const a = run(input({ sessions, settings: { since: at('2026-10-30') } }));
      expect(a.pay.filter((p) => p.source.startsWith('streak:'))).toEqual([
        { source: 'streak:2026-10-30', amount: 2, day: '2026-10-30' }, { source: 'streak:2026-10-31', amount: 4, day: '2026-10-31' }, { source: 'streak:2026-11-02', amount: 2, day: DAY }]);
      expect(a.streak).toBe(1);
    });
    it('leaves the run standing while today is still under 15 minutes, and caps the pay at 20', () => {
      const sessions = Array.from({ length: 12 }, (_, i) => sess('s' + i, Date.UTC(2026, 9, i + 1, 8), 30));
      const a = run(input({ sessions, now: Date.UTC(2026, 9, 13, 12), settings: { since: Date.UTC(2026, 9, 1), reconciled_at: Date.UTC(2026, 9, 13) } }));
      expect(a.streak).toBe(12);
      expect(a.pay.filter((p) => p.source.startsWith('streak:')).at(-1)).toEqual({ source: 'streak:2026-10-12', amount: 20, day: '2026-10-12' });
    });
    it('counts the streak by local days, so a session after local midnight starts a new day', () => {
      const sessions = [sess('a', Date.parse('2026-11-02T09:00:00Z'), 20), sess('b', Date.parse('2026-11-02T11:30:00Z'), 20)];
      expect(run(input({ sessions, now: T + H, settings: { tz: 'Pacific/Auckland', since: Date.parse('2026-11-02T00:00:00Z') } })).streak).toBe(2);
    });
    it('10 card reviews make a streak day', () => {
      expect(run(input({ reviews: [...reviews(10, { day: '2026-11-01' }), ...reviews(3)], settings: { since: Date.UTC(2026, 10, 1) } })).streak).toBe(1);
    });
    it('pays no streak day from before the day gameplay was last turned on', () => {
      const sessions = [sess('a', Date.UTC(2026, 10, 1, 8), 30), sess('b', T - H, 30)];
      const a = run(input({ sessions, settings: { since: Date.UTC(2026, 10, 1), on_at: Date.UTC(2026, 10, 2) } }));
      expect(a.pay.filter((p) => p.source.startsWith('streak:'))).toEqual([{ source: 'streak:2026-11-02', amount: 4, day: DAY }]);
    });
    it('one streak payment per day across zones', () => {
      /* paid in Auckland: 01:00 on 12-10 there; now in UTC it is still 12-10, and the same study dates to 12-09 */
      const start = Date.parse('2026-12-09T12:00:00Z'), now = Date.parse('2026-12-10T10:00:00Z');
      const ledger = [row('session:a', 6, '2026-12-10', start + H), row('streak:2026-12-10', 2, '2026-12-10', start + H)];
      const a = run(input({ now, sessions: [sess('a', start, 30)], ledger, settings: { since: Date.parse('2026-12-09T00:00:00Z'), reconciled_at: now - H } }));
      expect(a.pay).toEqual([]);
      expect(a.streak).toBe(1);
    });
  });

  it('reads the paid finishes and claimed tiers out of ledger rows', () => {
    const rows = [row('item:u:a', 5), row('item:u:b', 0), row(`item:c:${SP}:c:d`, 15), row('claim:t2', 50), row('session:x', 3)];
    expect([...paidItemIds(rows)]).toEqual(['a', 'c:d']);
    expect([...claimedTiers(rows)]).toEqual(['t2']);
  });
});

describe('ledger writes (D1)', () => {
  const day = '2026-12-11';
  const coins = async (id) => (await balanceStmt(env.DB, id).first()).coins;
  const count = async (id) => (await env.DB.prepare('SELECT count(*) AS n FROM buddy_ledger WHERE user_id = ?').bind(id).first()).n;

  it('spendStmt writes nothing when the balance is short', async () => {
    const id = await createUser('ledger-short');
    await grantStmt(env.DB, id, 5, day, 1).run();
    const r = await spendStmt(env.DB, id, { source: SOURCE.buy('foundry', 1), cost: 10, day, now: 2 }).run();
    expect(r.meta.changes).toBe(0);
    expect(await coins(id)).toBe(5);
  });

  it('two spends of the same source write one row', async () => {
    const id = await createUser('ledger-twice');
    await grantStmt(env.DB, id, 100, day, 1).run();
    const spend = () => spendStmt(env.DB, id, { source: SOURCE.buy('foundry', 1), cost: 10, day, now: 2 }).run();
    expect((await spend()).meta.changes).toBe(1);
    expect((await spend()).meta.changes).toBe(0);
    expect(await coins(id)).toBe(90);
  });

  it('spendStmt holds back when its extra condition fails', async () => {
    const id = await createUser('ledger-also');
    await grantStmt(env.DB, id, 100, day, 1).run();
    const also = { sql: 'AND ?6 = 1', binds: [0] };
    expect((await spendStmt(env.DB, id, { source: 'buy:x:1', cost: 10, day, now: 2, also }).run()).meta.changes).toBe(0);
  });

  it('grant then balance sums, and a claim pays once', async () => {
    const id = await createUser('ledger-grant');
    await grantStmt(env.DB, id, 7, day, 1).run();
    await grantStmt(env.DB, id, 5, day, 1).run();
    expect(await coins(id)).toBe(12);
    await claimStmt(env.DB, id, 't2', 30, day, 3).run();
    await claimStmt(env.DB, id, 't2', 30, day, 4).run();
    expect(await coins(id)).toBe(42);
    expect(await count(id)).toBe(3);
  });

  it('aiExtrasBought counts the day and the live window', async () => {
    const id = await createUser('ledger-ai');
    await grantStmt(env.DB, id, 500, day, 1).run();
    await spendStmt(env.DB, id, { source: SOURCE.buyAi('2026-12-10', 1), cost: 60, day: '2026-12-10', now: 100 }).run();
    await spendStmt(env.DB, id, { source: SOURCE.buyAi(day, 1), cost: 60, day, now: 200 }).run();
    expect(await aiExtrasBought(env.DB, id, { day, began: null, beganDay: null })).toEqual({ n: 1, counted: 1 });
    expect(await aiExtrasBought(env.DB, id, { day, began: 50, beganDay: '2026-12-10' })).toEqual({ n: 1, counted: 2 });
  });
});
