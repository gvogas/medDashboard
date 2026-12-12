// Who may do what in a shared space (spec §5). Every guard is a SQL fragment with its binds,
// run inside the statement that reads or writes, so there is no gap between the check and
// the act. A scope and a user id always come from the route and the session, never a body.
import { HttpError } from './http.js';
import { SPACE_ID } from './validate.js';

const PREFIX = { class: 'c', project: 'p' };

/**
 * 'u:<user id>' → {kind:'user', userId}; 'c:<space id>' → {kind:'class', spaceId};
 * 'p:<space id>' → {kind:'project', spaceId}; anything else null. A scope is at most 40
 * characters (the schema's CHECK) and never holds a comma (sync's cursor list).
 */
export function parseScope(scope) {
  if (typeof scope !== 'string' || scope.length > 40) return null;
  const prefix = scope.slice(0, 2), rest = scope.slice(2);
  if (prefix === 'u:') return rest && !/[\u0000-\u001f\u007f,]/.test(rest) ? { kind: 'user', userId: rest } : null;
  if ((prefix === 'c:' || prefix === 'p:') && SPACE_ID.test(rest)) return { kind: prefix === 'c:' ? 'class' : 'project', spaceId: rest };
  return null;
}

/** The scope of a space's rows. */
export const scopeOf = (kind, spaceId) => `${PREFIX[kind]}:${spaceId}`;

/* What each action needs beyond a live membership of a live space: (members alias, spaces alias) → SQL. */
const NEEDS = {
  member: () => '',   // reading a space: any live member, archived or not
  writer: (m, sp) => ` AND ${sp}.archived = 0`,   // a member's own writes (completing a task): an unarchived space
  editor: (m, sp) => ` AND ${sp}.archived = 0 AND ${m}.role IN ('owner', 'editor')`,   // shared facts: the owner or an editor
  owner: (m, sp) => ` AND ${sp}.archived = 0 AND ${m}.role = 'owner'`,   // the owner's own acts: codes, roles, inviting with another role, handing it on
  keeper: (m) => ` AND ${m}.role = 'owner'`,   // the owner's management, archived or not: roles, transfer, removing, archiving
  nonOwner: (m) => ` AND ${m}.role != 'owner'`,   // leaving or being removed: a live member who is not the owner, archived or not
};

/**
 * The one membership check, as an EXISTS(...) SQL fragment: a live member of a live space,
 * plus what `need` asks ('member', 'writer', 'editor', 'owner', 'keeper' or 'nonOwner').
 * `space` and `user` are the bind slots to put in it ('?' by default, '?2' in a statement
 * that numbers its parameters); `alias` names the members table, so two checks can share a
 * statement. The caller binds its own slots. Throws on a need, slot or alias it does not know.
 */
export function spaceGuard(need, { space = '?', user = '?', alias = 'gm' } = {}) {
  if (!Object.hasOwn(NEEDS, need)) throw new Error('spaceGuard: unknown need ' + need);
  if (!/^\?\d*$/.test(space) || !/^\?\d*$/.test(user) || !/^[a-z]+$/.test(alias)) throw new Error('spaceGuard: bad slot or alias');
  const sp = alias + 's';
  return `EXISTS (SELECT 1 FROM members AS ${alias} JOIN spaces AS ${sp} ON ${sp}.id = ${alias}.space_id
    WHERE ${alias}.space_id = ${space} AND ${alias}.user_id = ${user} AND ${alias}.deleted_at IS NULL AND ${sp}.deleted_at IS NULL${NEEDS[need](alias, sp)})`;
}
const guard = (need) => (spaceId, userId) => ({ sql: spaceGuard(need), binds: [spaceId, userId] });
/** Reading a space: any live member, archived or not. */
export const memberGuard = guard('member');
/** A member's own writes (completing a task): any live member of an unarchived space. */
export const writerGuard = guard('writer');
/** Shared facts: the owner or an editor of an unarchived space. */
export const editorGuard = guard('editor');
/** The owner's own acts on an unarchived space: codes, roles, inviting with another role, handing it on. */
export const ownerGuard = guard('owner');
/** The owner's management of the space, archived or not: roles, transfer, removing, archiving (Stage 5 plan, Decision 4). */
export const keeperGuard = guard('keeper');

/** The class's one course and the project's 'project' item are made with the space and live as long as it does. */
export const madeWithSpace = (table, id) => table === 'courses' || id === 'project';

/**
 * Who may write a shared row (`space` is a roleOf result, `op` 'put' or 'delete'): 'editor' for
 * the owner or an editor, 'memberTask' for a project member's put of a task. Throws 403
 * archived for an archived space, and 403 forbidden for a member's other writes, for the
 * class course or the project item deleted, and for either made new (revision 0).
 */
export function sharedWrite(space, table, id, op, revision) {
  if (space.archived) throw new HttpError(403, { error: 'archived' });
  if (space.role === 'member') {
    if (op === 'put' && space.kind === 'project' && table === 'items') return 'memberTask';
    throw new HttpError(403, { error: 'forbidden' });
  }
  if (madeWithSpace(table, id) && (op === 'delete' || revision === 0)) throw new HttpError(403, { error: 'forbidden' });
  return 'editor';
}

/** {kind, role, archived} of this person in the space, or null outside it (or if it is deleted). */
export async function roleOf(db, userId, spaceId) {
  const r = await db.prepare(`SELECT s.kind, s.archived, m.role FROM members AS m JOIN spaces AS s ON s.id = m.space_id
    WHERE m.space_id = ? AND m.user_id = ? AND m.deleted_at IS NULL AND s.deleted_at IS NULL`).bind(spaceId, userId).first();
  return r ? { kind: r.kind, role: r.role, archived: r.archived === 1 } : null;
}

/**
 * Throws the answer a refused action gets: 404 to someone outside the space (ids reveal
 * nothing), 403 archived for a write to an archived space, 403 forbidden for a member
 * asking for an editor's action. `need` is 'read', 'write' or 'editor'. Returns the role
 * when the action is allowed, so a caller can look for another cause of a miss.
 */
export async function assertAllowed(db, userId, spaceId, need) {
  const r = await roleOf(db, userId, spaceId);
  if (!r) throw new HttpError(404, { error: 'not_found' });
  if (need === 'read') return r;
  if (r.archived) throw new HttpError(403, { error: 'archived' });
  if (need === 'editor' && r.role === 'member') throw new HttpError(403, { error: 'forbidden' });
  return r;
}

/** As assertAllowed(…, 'editor'), and 403 forbidden for anyone in the space but its owner. */
export async function assertOwner(db, userId, spaceId) {
  const r = await assertAllowed(db, userId, spaceId, 'editor');
  if (r.role !== 'owner') throw new HttpError(403, { error: 'forbidden' });
  return r;
}

/** 404 outside the space, 403 forbidden for anyone in it but its owner; archived or not. */
export async function assertKeeper(db, userId, spaceId) {
  const r = await assertAllowed(db, userId, spaceId, 'read');
  if (r.role !== 'owner') throw new HttpError(403, { error: 'forbidden' });
  return r;
}
