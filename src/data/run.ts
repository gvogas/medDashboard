// A study run on this device: starts, pauses, skips, stops, and logs its study time.
// The run is kept in IndexedDB's meta store (the kept run, core/kept-run.ts), so a reload picks
// it up; every action reloads that copy and saves to it. Only the finished session syncs.
// study-timer.ts draws from read() and listens with onTick().
// A run in a study room (room.ts) carries `room`: its clock is the room's, which adopt()
// replaces on each poll, and it logs as the session 'r-' + the room id.

import * as store from "@/core/store"
import { data } from "@/core/store"
import * as timer from "@/core/timer"
import * as kept from "@/core/kept-run"
import type { RoomLink, StoredRun, RunAction } from "@/core/kept-run"
import { uid } from "@/core/model"
import { refOf } from "./refs"
import type { Flow, StepKind } from "./types"
import { MINUTE_MS } from "@/lib/time"
import { toast, TOAST_LONG_MS } from "./toast"
import * as sync from "@/core/sync"
import { activeBuddy, gainSince } from "./buddy"

export type { RoomLink, StoredRun }
/** What read() gives: the timer's state and what the run is logged against. */
export interface RunRead extends timer.RunState { courseId: string | null; itemId: string | null; flow: Flow; startedAt: number; room: RoomLink | null }
export type RunEvent = "tick" | "step" | "start" | "end"

/* store.meta is looked up on use, so a test that mocks the store without it still loads this module */
const slot = kept.slotOf({ get: (key) => store.meta.get(key), set: (key, value) => store.meta.set(key, value) })
let run: StoredRun | null = null
let ticker: ReturnType<typeof setInterval> | null = null, lastStep: string | null = null
let wake: WakeLockSentinel | null = null, audio: AudioContext | null = null
const listeners = new Set<(state: RunRead | null, event: RunEvent) => void>()

/** fn(state, event): event is 'tick', 'step' (a new step began), 'start' or 'end'. */
export const onTick = (fn: (state: RunRead | null, event: RunEvent) => void) => listeners.add(fn)
const emit = (event: RunEvent) => { const s = read(); for (const fn of listeners) fn(s, event) }

export const active = () => !!run
export function read(now = Date.now()): RunRead | null {
    return run ? { ...timer.read(run, now), courseId: run.courseId, itemId: run.itemId, flow: run.flow, startedAt: run.startedAt, room: run.room ?? null } : null
}

/** Whole rounds of study in `ms`: a room run logs the rounds' worth you studied, not the room's. */
const roundsIn = (flow: Flow, ms: number) => {
    const per = flow.steps.reduce((a, [k, m]) => a + (k === "study" ? m * MINUTE_MS : 0), 0)
    return Math.min(flow.rounds, Math.floor(ms / per))
}

/** Your study in a room run: earlier stints, and the room's study since you last joined. */
export function roomStudyMs(r: Pick<StoredRun, "room"> & timer.Run, now = Date.now()): number {
    if (!r.room) return timer.read(r, now).studyMs
    return r.room.earlierMs + Math.max(0, timer.read(r, now).studyMs - r.room.joinedStudyMs)
}

/** On sign-in: resume a run this device was in the middle of. */
export async function load() {
    const found = await slot.get() as StoredRun | null | undefined
    run = found && typeof found.id === "string" && timer.resumable(found) ? found : null
    if (!run) { if (found) await slot.set(null); return }   /* a damaged run would stop sign-in */
    if (timer.read(run).done) { await finish(true); return }
    lastStep = stepKey(run)
    tick()
    ensureTicking()
}

const save = () => slot.set(run)
const stepKey = (r: StoredRun) => { const s = timer.read(r); return s.round + ":" + s.index }

function ensureTicking() {
    if (!ticker) ticker = setInterval(tick, 250)
}

function tick() {
    if (!run) return
    const s = timer.read(run)
    if (s.done) { finish(true).catch(() => {}); return }
    const key = s.round + ":" + s.index
    if (key !== lastStep) {
        lastStep = key
        chime(s.kind)
        emit("step")
    } else emit("tick")
}

/** Full screen and sound, which the browser allows only inside a click: before any wait. */
export function prime() {
    unlockAudio()
    fullscreen(true)
}

const { clockOf } = kept   /* the clock fields only */

/** Begin a run, after prime() in the Start click; in a room, on the room's clock. */
export async function begin(flow: Flow, courseId: string, itemId: string | null, room?: { link: RoomLink; clock: timer.Run }) {
    run = room
        ? { ...clockOf(room.clock), id: "r-" + room.link.id, courseId, itemId: itemId || null, room: room.link }
        : { ...timer.start(flow), id: uid(), courseId, itemId: itemId || null }
    lastStep = stepKey(run)
    await save()
    holdScreen()
    ensureTicking()
    emit("start")
}

/** A room's latest clock, and your place in it. Nothing when this is not that room's run. */
export async function adopt(clock: timer.Run, link: RoomLink) {
    if (!run?.room || run.room.id !== link.id) return
    const was = run.pausedAt
    run = { ...run, ...clockOf(clock), room: link }
    if (run.pausedAt === null && was !== null) holdScreen()
    else if (run.pausedAt !== null && was === null) releaseScreen()
    await save()
    tick()
}

/** Do `action` on the kept run (kept-run.ts reloads it and saves the result), and take that copy as this tab's.
    False when the run is not this tab's to carry on: another tab logged it, or started another. */
async function apply(action: RunAction): Promise<boolean> {
    const mine = run
    if (!mine) return false
    const result = await kept.act(slot, mine, action)
    if (!run || run.id !== mine.id) return false   /* it ended here while the kept copy was read */
    if (result.outcome === "gone") {
        run = null
        teardown()
        emit("end")
        return false
    }
    if (run !== mine && run.room && result.outcome === "running") {
        /* a room poll's adopt() brought in the room's clock while the kept run was read: that clock stays, and only the pick is taken */
        run = { ...run, courseId: result.run.courseId, itemId: result.run.itemId }
        await save()
        return true
    }
    run = result.run
    if (result.outcome === "replaced") {
        lastStep = stepKey(run)
        if (run.pausedAt === null) holdScreen(); else releaseScreen()
        ensureTicking()
        emit("start")
        return false
    }
    return true
}

/** Change what the run is logged against (a room member picks another class mid-run). */
export async function setPick(courseId: string, itemId: string | null) {
    if (await apply({ type: "pick", courseId, itemId })) emit("tick")
}

export async function togglePause() {
    if (!run || run.room) return
    if (!await apply({ type: run.pausedAt === null ? "pause" : "resume" })) return
    if (run!.pausedAt === null) holdScreen(); else releaseScreen()
    /* a run kept after a failed Stop & log has no ticker (finish stopped it): resumed, it must tick again, or the clock stands still and the run never ends */
    ensureTicking()
    emit("tick")
}

export async function skip() {
    if (!run || run.room) return
    if (await apply({ type: "skip" })) tick()
}

/** Stop & log: save the study time done so far. */
export const stop = () => finish()

/* With gameplay on: once the session has uploaded and the Buddy answered, "+N XP". Offline, or
   with nothing new, it says nothing. The XP is read now, before the upload can change it. */
function xpToast() {
    const before = activeBuddy()?.xp
    if (before === undefined) return
    sync.syncNow().then(() => gainSince(before)).then((n) => { if (n > 0) toast(`+${n} XP`) }).catch(() => {})
}

function teardown() {
    if (ticker) clearInterval(ticker)
    ticker = null
    releaseScreen()
    fullscreen(false)
}

/* True while a natural end reads the kept run: a tick or visibility change meanwhile finds the run still there, and leaves it to that read. */
let settling = false

/** Log the run and clear it. `natural`: its clock ran out here (not Stop & log), so the clock another tab kept is checked first. */
async function finish(natural = false) {
    if (!run || (natural && settling)) return
    const ended = run
    let basis = ended   /* what a failed log keeps: the run with the clock as kept, once that is read */
    let event: RunEvent | null = "end"   /* null: another end took over while the kept run was read */
    let owned = false   /* once the kept run is read and this run is still the tab's */
    try {
        if (natural) settling = true
        let settled
        try { settled = await kept.settle(slot, ended, natural) } finally { if (natural) settling = false }
        /* By id: a room poll's adopt() swaps the run's object, and a Stop & log must still log. Signed out,
           another begin, or another end that already took the run: this one leaves it alone. */
        if (run?.id !== ended.id) { event = null; return }
        owned = true
        if (settled.outcome === "carryOn") {
            /* another tab kept it paused or skipped and its clock as kept is not done: take that clock and carry on (audit T1) */
            run = settled.run
            lastStep = stepKey(run)
            if (run.pausedAt !== null) releaseScreen()
            event = "tick"   /* the run is still there: a tick, not an end */
            return
        }
        run = null
        if (settled.outcome === "log") basis = settled.run
        teardown()
        /* "gone" logs nothing: another tab of this device has logged this run already */
        if (settled.outcome === "log") {
            /* a solo run's clock as kept: another tab of this device may have paused or skipped it since this one read it */
            const clock = settled.run
            const s = timer.read(clock)
            const minutes = timer.loggedMinutes({ studyMs: roomStudyMs(clock) })
            /* the session first: if it fails, the kept run is still there on the next load */
            if (minutes >= 1) {
                /* back in a room after leaving it: the same session, written again with the total */
                const before = ended.room ? data.study_sessions.find((x) => x.id === ended.id) : undefined
                await store.saveStudySession({
                    ...before,
                    /* the run holds keys; the session stores the ids and the space they are in */
                    id: ended.id, ...refOf(ended.courseId, ended.itemId),
                    startedAt: ended.room ? ended.room.joinedAt : ended.startedAt, studyMinutes: minutes, roundsDone: ended.room ? roundsIn(ended.flow, roomStudyMs(ended)) : s.roundsDone,
                    ...(ended.room ? { roomId: ended.room.id } : {}),
                })
                xpToast()
            } else {
                /* under a minute: nothing to log, and this says so rather than vanishing */
                toast("Under a minute, so nothing was logged.")
            }
            await kept.clear(slot, ended.id)
        }
        if (!ended.pausedAt && timer.read(ended).done) chime("done")
    } catch {
        if (!owned && run?.id !== ended.id) { event = null; return }   /* signed out while the read was failing */
        event = "tick"
        teardown()
        /* kept paused where it stopped, so it neither loses nor gains minutes before it is logged; kept in memory too, so Stop & log can be tried again */
        const paused = basis.pausedAt === null ? { ...basis, ...timer.pause(basis) } : basis
        run = paused
        await slot.set(paused).catch(() => {})
        toast("Your study time could not be saved, so the run is kept paused. Try Stop & log again.", { error: true, ms: TOAST_LONG_MS })
    } finally {
        if (event) emit(event)   /* the page leaves the run behind, unless it is still there to try again */
    }
}

/* ── the screen: full screen and a wake lock, both optional ── */

export function fullscreen(on: boolean) {
    try {
        if (on && !document.fullscreenElement) document.documentElement.requestFullscreen?.()?.catch(() => {})
        if (!on && document.fullscreenElement) document.exitFullscreen?.()?.catch(() => {})
    } catch {}
}

async function holdScreen() {
    if (!run || run.pausedAt !== null || wake || !navigator.wakeLock) return
    try {
        wake = await navigator.wakeLock.request("screen")
        wake.addEventListener("release", () => { wake = null })
    } catch { wake = null }
}
function releaseScreen() { wake?.release().catch(() => {}); wake = null }
/* The browser drops the lock when the tab is hidden; take it again on return. */
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") { holdScreen(); tick() } })

/* ── a short chime when a step changes: two notes up for study, down for a break ── */

function unlockAudio() {
    try {
        audio ||= new (window.AudioContext || window.webkitAudioContext!)()
        if (audio.state === "suspended") audio.resume()
    } catch { audio = null }
}

function chime(kind: StepKind | "done") {
    if (!audio) return
    const ac = audio
    const notes = kind === "study" ? [523.25, 783.99] : kind === "break" ? [659.25, 440] : [523.25, 659.25, 783.99]
    const t0 = ac.currentTime
    notes.forEach((f, i) => {
        const osc = ac.createOscillator(), gain = ac.createGain(), t = t0 + i * 0.18
        osc.type = "sine"; osc.frequency.value = f
        gain.gain.setValueAtTime(0.0001, t)
        gain.gain.exponentialRampToValueAtTime(0.18, t + 0.02)
        gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.5)
        osc.connect(gain).connect(ac.destination)
        osc.start(t); osc.stop(t + 0.55)
    })
}

/** Signing out: forget the run without logging it. */
export function reset() {
    run = null
    if (ticker) clearInterval(ticker)
    ticker = null
    releaseScreen()
}
