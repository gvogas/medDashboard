import { describe, it, expect } from 'vitest';
import { SOURCE, parseSource, mayRaise, RAISE_SQL, dayOf } from '../worker/ledger.js';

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
