// The Study Buddy's XP and health rules on plain rows (what the ledger pays is tested through `owed` in ledger.test.js).
import { describe, expect, it } from 'vitest';
import { xpOf, healthOf } from '../worker/buddy.js';

const H = 3_600_000;
const T = Date.UTC(2026, 10, 2, 12);                  /* 2026-11-02 12:00 UTC */

describe('XP', () => {
  it('is counted minutes plus 10 per paid finish still finished, plus the bonus', () => {
    expect(xpOf({ counted: [{ counted: 200 }, { counted: 40 }], finishes: 3, bonus: 50 })).toBe(240 + 30 + 50);
  });
});

describe('health', () => {
  const days = (n) => Array.from({ length: n }, (_, i) => new Date(T - (n - 1 - i) * 24 * H).toISOString().slice(0, 10));
  it('starts at 100, loses 10 for a missed lab and 5 for each idle day from the 4th, gains 1 per 10 minutes', () => {
    const window = days(6);                                                     /* 10-28 .. 11-02 */
    const h = healthOf({ window, minutesByDay: { '2026-11-02': 25 }, events: [{ day: '2026-10-28', change: -10 }] });
    /* -10 on 10-28; idle 10-28..11-01 is five days: the 4th and 5th cost 5 each; +2 on 11-02 */
    expect(h).toBe(100 - 10 - 10 + 2);
  });
  it('never goes below 0 or above 100', () => {
    expect(healthOf({ window: days(1), minutesByDay: { [days(1)[0]]: 2000 }, events: [] })).toBe(100);
    expect(healthOf({ window: days(1), minutesByDay: {}, events: Array(20).fill({ day: days(1)[0], change: -10 }) })).toBe(0);
  });
});
