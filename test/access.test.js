import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { createUser } from './helpers.js';
import { makeSpace, setMember, spaceRevision } from './spaces.js';
import { assertAllowed, editorGuard, keeperGuard, madeWithSpace, memberGuard, ownerGuard, parseScope, roleOf, scopeOf, sharedWrite, spaceGuard, writerGuard } from '../worker/access.js';
import { touchSpace } from '../worker/spaces.js';
import { upsertRow } from '../worker/db.js';

/* One yes/no from a guard's SQL, with the person as ?1 and the space as ?2. */
const ask = async (need, spaceId, userId) =>
  (await env.DB.prepare(`SELECT ${spaceGuard(need, { space: '?2', user: '?1' })} AS ok`).bind(userId, spaceId).first()).ok;

describe('scopes', () => {
  it('parse the three kinds and refuse anything else', () => {
    expect(parseScope('u:u-ana')).toEqual({ kind: 'user', userId: 'u-ana' });
    expect(parseScope('c:abcdefghij12')).toEqual({ kind: 'class', spaceId: 'abcdefghij12' });
    expect(parseScope('p:abcdefghij12')).toEqual({ kind: 'project', spaceId: 'abcdefghij12' });
    for (const bad of ['', 'u:', 'c:short', 'c:ABCDEFGHIJ12', 'x:abcdefghij12', 'c:abcdefghij123', 'u:a,b', 'u:' + 'x'.repeat(39), 42, null]) {
      expect(parseScope(bad)).toBeNull();
    }
    expect(scopeOf('class', 'abcdefghij12')).toBe('c:abcdefghij12');
    expect(scopeOf('project', 'abcdefghij12')).toBe('p:abcdefghij12');
  });
});

describe('the guards', () => {
  it('answer every need for every role, in a live space, an archived one and a deleted one', async () => {
    const ids = {};
    for (const name of ['owner', 'editor', 'member', 'left', 'outsider']) ids[name] = await createUser('ac-' + name);
    const members = { [ids.owner]: 'owner', [ids.editor]: 'editor', [ids.member]: 'member', [ids.left]: 'member' };
    const live = await makeSpace({ members });
    await setMember(live.id, ids.left, null);
    const archived = await makeSpace({ archived: 1, members });
    await setMember(archived.id, ids.left, null);
    const deleted = await makeSpace({ members });
    await env.DB.prepare('UPDATE spaces SET deleted_at = 5 WHERE id = ?').bind(deleted.id).run();
    expect(await roleOf(env.DB, ids.owner, deleted.id)).toBeNull();
    const needs = ['member', 'writer', 'editor', 'owner', 'keeper', 'nonOwner'];
    /* per person: [member, writer, editor, owner, keeper, nonOwner] */
    const table = {
      live: { owner: [1, 1, 1, 1, 1, 0], editor: [1, 1, 1, 0, 0, 1], member: [1, 1, 0, 0, 0, 1], left: [0, 0, 0, 0, 0, 0], outsider: [0, 0, 0, 0, 0, 0] },
      archived: { owner: [1, 0, 0, 0, 1, 0], editor: [1, 0, 0, 0, 0, 1], member: [1, 0, 0, 0, 0, 1], left: [0, 0, 0, 0, 0, 0], outsider: [0, 0, 0, 0, 0, 0] },
      deleted: Object.fromEntries(Object.keys(ids).map((name) => [name, [0, 0, 0, 0, 0, 0]])),
    };
    /* the five named guards are the same checks, so each must match its own column of the table */
    const named = { member: memberGuard, writer: writerGuard, editor: editorGuard, owner: ownerGuard, keeper: keeperGuard };
    const askNamed = async (need, spaceId, userId) => {
      const g = named[need](spaceId, userId);
      return (await env.DB.prepare(`SELECT ${g.sql} AS ok`).bind(...g.binds).first()).ok;
    };
    for (const [state, space] of Object.entries({ live, archived, deleted })) {
      for (const [name, want] of Object.entries(table[state])) {
        const got = [], gotNamed = [];
        for (const need of needs) {
          got.push(await ask(need, space.id, ids[name]));
          gotNamed.push(named[need] ? await askNamed(need, space.id, ids[name]) : want[needs.indexOf(need)]);
        }
        expect([state, name, got]).toEqual([state, name, want]);
        expect([state, name, gotNamed]).toEqual([state, name, want]);
      }
    }
  });

  it('keep their (spaceId, userId) shape and take the slots and alias asked for', async () => {
    const owner = await createUser('ac-shape');
    const s = await makeSpace({ members: { [owner]: 'owner' } });
    for (const guard of [memberGuard, writerGuard, editorGuard, ownerGuard, keeperGuard]) expect(guard(s.id, owner).binds).toEqual([s.id, owner]);
    expect(() => spaceGuard('member', { space: '?1; DROP' })).toThrow();
    expect(() => spaceGuard('member', { alias: 'a b' })).toThrow();
    expect(() => spaceGuard('nobody')).toThrow();
    expect(spaceGuard('member', { space: '?3', user: '?4', alias: 'zz' })).toMatch(/zz\.space_id = \?3 AND zz\.user_id = \?4/);
  });

  it('explain a refusal: 404 outside the space, 403 archived, 403 forbidden', async () => {
    const owner = await createUser('ac-why-owner'), member = await createUser('ac-why-member'), outsider = await createUser('ac-why-out');
    const s = await makeSpace({ kind: 'project', members: { [owner]: 'owner', [member]: 'member' } });
    expect(await roleOf(env.DB, member, s.id)).toEqual({ kind: 'project', role: 'member', archived: false });
    await expect(assertAllowed(env.DB, outsider, s.id, 'read')).rejects.toMatchObject({ status: 404, body: { error: 'not_found' } });
    await expect(assertAllowed(env.DB, member, s.id, 'editor')).rejects.toMatchObject({ status: 403, body: { error: 'forbidden' } });
    expect(await assertAllowed(env.DB, member, s.id, 'write')).toMatchObject({ role: 'member' });
    await env.DB.prepare('UPDATE spaces SET archived = 1 WHERE id = ?').bind(s.id).run();
    expect(await assertAllowed(env.DB, member, s.id, 'read')).toMatchObject({ archived: true });
    await expect(assertAllowed(env.DB, owner, s.id, 'editor')).rejects.toMatchObject({ status: 403, body: { error: 'archived' } });
  });
});

describe('sharedWrite', () => {
  const outcome = (...args) => { try { return sharedWrite(...args); } catch (e) { return `${e.status} ${e.body.error}`; } };

  it('says who writes what: editors, members on project tasks, nobody on an archived space', () => {
    let n = 0;
    for (const archived of [false, true]) for (const role of ['owner', 'editor', 'member']) for (const kind of ['class', 'project'])
      for (const [table, id] of [['items', 'a1'], ['items', 'project'], ['courses', 'web']]) for (const op of ['put', 'delete']) for (const revision of [0, 5]) {
        if (table === 'courses' && kind !== 'class') continue;
        const made = id === 'project' || table === 'courses';
        let want;
        if (archived) want = '403 archived';
        else if (role === 'member') want = op === 'put' && kind === 'project' && table === 'items' ? 'memberTask' : '403 forbidden';
        else if (made && (op === 'delete' || revision === 0)) want = '403 forbidden';
        else want = 'editor';
        const got = outcome({ kind, role, archived }, table, id, op, revision);
        expect([role, kind, table, id, op, revision, archived, got]).toEqual([role, kind, table, id, op, revision, archived, want]);
        n++;
      }
    expect(n).toBeGreaterThan(50);
    expect(madeWithSpace('courses', 'web')).toBe(true);
    expect(madeWithSpace('items', 'project')).toBe(true);
    expect(madeWithSpace('items', 'a1')).toBe(false);
  });
});

describe('space revisions', () => {
  it('move above every other space and the change feed, even when no row changed', async () => {
    const owner = await createUser('ac-revision');
    const a = await makeSpace({ members: { [owner]: 'owner' } }), b = await makeSpace({ members: { [owner]: 'owner' } });
    expect(await spaceRevision(b.id)).toBeGreaterThan(await spaceRevision(a.id));
    await touchSpace(env.DB, a.id).run();
    expect(await spaceRevision(a.id)).toBeGreaterThan(await spaceRevision(b.id));
    const saved = await upsertRow(env.DB, 'quotes', owner, 'q', { text: 'Go', source: '' });
    await touchSpace(env.DB, b.id).run();
    expect(await spaceRevision(b.id)).toBeGreaterThan(saved.revision);
  });
});
