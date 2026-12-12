// The real store (src/core/store.ts) on fake-indexeddb, for tests that run against it instead of a mock.
// Each test opens its own test-<n> user, so no test sees another's rows, and closes it after.
import "fake-indexeddb/auto"
import * as store from "@/core/store"
import type { ServerProfile } from "@/core/store"

let count = 0

/** Opens the store for a fresh `test-<n>` user, with the given profile fields, and returns it. */
export async function openRealStore(profile: Partial<ServerProfile> = {}): Promise<typeof store> {
    await store.open({ ...profile, id: `test-${++count}`, username: `test-${count}` } as ServerProfile)
    return store
}

/** Closes the store, so the next test opens its own user. */
export async function closeRealStore(): Promise<void> {
    await store.close()
}
