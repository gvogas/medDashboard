// The real store (src/core/store.ts) on fake-indexeddb, for tests that run against it instead of a mock.
// Each test opens its own test-<n> user (with a random tail, so no pool setting can make two share a
// database), so no test sees another's rows, and closes it after.
import "fake-indexeddb/auto"
import { act } from "@testing-library/react"
import type { vi } from "vitest"
import * as store from "@/core/store"
import type { ServerProfile } from "@/core/store"

/* fake-indexeddb runs its reads and writes on setImmediate, looked up as each is scheduled. Counting the ones
   outstanding lets storeIdle() wait for the store to go quiet. */
const realImmediate = globalThis.setImmediate
let outstanding = 0
globalThis.setImmediate = ((fn: (...args: unknown[]) => void, ...args: unknown[]) => {
    outstanding++
    return realImmediate(() => { outstanding--; fn(...args) })
}) as typeof setImmediate

/** What fake timers should fake: not setImmediate, which the store stand-in needs real. */
export const FAKE_TIMERS: NonNullable<Parameters<typeof vi.useFakeTimers>[0]> = {
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date", "performance", "requestAnimationFrame", "cancelAnimationFrame", "requestIdleCallback", "cancelIdleCallback"],
}

/** Waits until the store has no read or write left to run (quiet for two turns), inside act so the redraws after it land. */
export const storeIdle = () => act(async () => {
    let quiet = 0
    for (let turns = 0; turns < 5000 && quiet < 2; turns++) {
        await new Promise<void>((resolve) => realImmediate(resolve))
        quiet = outstanding === 0 ? quiet + 1 : 0
    }
    if (quiet < 2) throw new Error("the store never went idle")
})

let count = 0

/** Opens the store for a fresh `test-<n>` user, with the given profile fields, and returns it. */
export async function openRealStore(profile: Partial<ServerProfile> = {}): Promise<typeof store> {
    const id = `test-${++count}-${Math.random().toString(36).slice(2, 8)}`
    await store.open({ ...profile, id, username: id } as ServerProfile)
    return store
}

/** Closes the store, so the next test opens its own user. */
export async function closeRealStore(): Promise<void> {
    await store.close()
}
