// The kept run: the run a device keeps in its meta store (run.ts), and the rules for changing
// it. Every tab of the device may act on the run, so no action trusts the tab's own copy: it
// reloads the kept run, applies to that copy and saves it. A tab that acts on a run another
// tab has logged, or replaced, brings nothing back. act() and clear() are a get and then a
// set, not one transaction, so two tabs acting in the same millisecond can still lose an update. No DOM.

import * as timer from './timer.ts';

/** A run's place in a room: the room, when you first joined (on this device's clock), the room's
    study time when you last joined, and what earlier stints in it came to. */
export interface RoomLink { id: string; joinedAt: number; joinedStudyMs: number; earlierMs: number }
/** timer.start() plus what the run is logged against. */
export interface StoredRun extends timer.Run { id: string; courseId: string | null; itemId: string | null; room?: RoomLink }

/** Where the kept run is read and written: the meta store, as far as this needs it. */
export interface KeptSlot { get(): Promise<unknown>; set(run: StoredRun | null): Promise<unknown> }

export type RunAction =
  | { type: 'pause' }
  | { type: 'resume' }
  | { type: 'skip' }
  | { type: 'pick'; courseId: string; itemId: string | null };

export type ActResult =
  | { outcome: 'running'; run: StoredRun }
  | { outcome: 'gone' }
  | { outcome: 'replaced'; run: StoredRun };

export type SettleResult =
  | { outcome: 'carryOn'; run: StoredRun }
  | { outcome: 'log'; run: StoredRun }
  | { outcome: 'gone' };

const KEY = 'studyRun';

/** The kept run's slot in a `{get, set}` meta store. */
export const slotOf = (meta: { get(key: string): Promise<unknown>; set(key: string, value: unknown): Promise<unknown> | unknown }): KeptSlot => ({
  get: () => meta.get(KEY),
  set: async (run) => { await meta.set(KEY, run); },
});

/** The clock's own fields of a run. */
export const clockOf = (r: timer.Run): timer.Run => ({
  flow: r.flow, startedAt: r.startedAt, pausedAt: r.pausedAt, pausedMs: r.pausedMs, skippedMs: r.skippedMs, skippedStudyMs: r.skippedStudyMs,
});

const keptOf = async (slot: KeptSlot): Promise<StoredRun | null> => {
  const kept = await slot.get() as StoredRun | null | undefined;
  return kept && typeof kept.id === 'string' ? kept : null;
};

/** The tab's run with the clock as kept. A solo run's clock may have moved in another tab; a
    room run's is the room's, which the tab already holds. */
const merged = (local: StoredRun, kept: StoredRun): StoredRun => local.room ? local : { ...local, ...clockOf(kept) };

/** Pause, resume, skip or pick on the kept copy of `local`, and save it. `gone`: the kept run
    is missing (another tab logged it), and nothing is saved. `replaced`: another run is kept now. */
export async function act(slot: KeptSlot, local: StoredRun, action: RunAction, now = Date.now()): Promise<ActResult> {
  const kept = await keptOf(slot);
  if (!kept) return { outcome: 'gone' };
  if (kept.id !== local.id) return { outcome: 'replaced', run: kept };
  const base = merged(local, kept);
  /* the timer copies the run with its changes, so the id and what it is logged against stay */
  const run: StoredRun = action.type === 'pause' ? timer.pause(base, now) as StoredRun
    : action.type === 'resume' ? timer.resume(base, now) as StoredRun
    : action.type === 'skip' ? timer.skip(base, now) as StoredRun
    : { ...base, courseId: action.courseId, itemId: action.itemId || null };
  await slot.set(run);
  return { outcome: 'running', run };
}

/** What to do with a run that ends. `carryOn`: its clock ran out here (`natural`, not Stop & log)
    but as kept it is not done, because another tab paused or skipped it; logging now would log
    it early. `log`: the run with the kept clock, for the caller to log. `gone`: nothing is kept
    for it, so another tab has logged it. Nothing is saved. */
export async function settle(slot: KeptSlot, local: StoredRun, natural: boolean, now = Date.now()): Promise<SettleResult> {
  const kept = await keptOf(slot);
  if (!kept || kept.id !== local.id) return { outcome: 'gone' };
  const run = merged(local, kept);
  if (natural && !local.room && !timer.read(run, now).done) return { outcome: 'carryOn', run };
  return { outcome: 'log', run };
}

/** Empty the slot, but only while the kept run is still `id`. */
export async function clear(slot: KeptSlot, id: string): Promise<void> {
  const kept = await keptOf(slot);
  if (kept?.id === id) await slot.set(null);
}
