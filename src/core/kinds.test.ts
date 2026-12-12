import { describe, expect, it } from "vitest"
import { STORES } from "./db"
import { KINDS, KIND_LIST, SHARED, earns, kindOfKey, uploadRank } from "./kinds"
import type { PendingOp } from "./db"

const op = (key: string, kind = "put"): PendingOp => ({ key, op: kind, body: null, revision: 0, reviewRequired: false, token: "t", owner: "o" })

describe("record kinds", () => {
    it.each(KIND_LIST)("%s normalizes {id:'x'} to a row with id 'x'", (kind) => {
        const normalize = KINDS[kind].normalize as (raw: unknown) => { id: string }
        expect(normalize({ id: "x" }).id).toBe("x")
    })

    it("every kind and shared store is in STORES (a store left out is never created on upgrade)", () => {
        for (const kind of KIND_LIST) expect(STORES).toContain(kind)
        for (const store of Object.keys(SHARED)) expect(STORES).toContain(store)
    })

    it("each shared store belongs to the kind that names it", () => {
        for (const store of Object.keys(SHARED) as (keyof typeof SHARED)[]) expect(KINDS[SHARED[store].kind].shared).toBe(store)
        for (const kind of KIND_LIST) {
            const store = KINDS[kind].shared
            if (store) expect(SHARED[store].kind).toBe(kind)
        }
    })

    it("which shared stores you write, and which keep a class's tombstones", () => {
        expect(Object.entries(SHARED).filter(([, s]) => s.writable).map(([k]) => k).sort()).toEqual(["shared_courses", "shared_items"])
        expect(Object.entries(SHARED).filter(([, s]) => s.keepsClassTombstones).map(([k]) => k)).toEqual(["shared_items"])
    })

    it("earns is exactly study_sessions, items, marks, card_reviews", () => {
        expect(KIND_LIST.filter((k) => KINDS[k].earns).sort()).toEqual(["card_reviews", "items", "marks", "study_sessions"])
        for (const k of ["study_sessions", "items", "marks", "card_reviews"]) expect(earns(op(`${k}:a`))).toBe(true)
        for (const k of ["courses", "quotes", "achievements", "space_prefs", "decks", "cards", "card_state"]) expect(earns(op(`${k}:a`))).toBe(false)
        /* a delete of an earning kind still earns */
        expect(earns(op("items:a", "delete"))).toBe(true)
        /* a shared row's edit and the profile pay nothing */
        expect(earns(op("shared_items:c:abcdefghijkl:a"))).toBe(false)
        expect(earns(op("profile"))).toBe(false)
    })

    it("course and deck puts rank 0, items and cards 1, marks, space_prefs, card_state and card_reviews 2, course and deck deletes 3", () => {
        for (const k of ["courses", "decks"]) {
            expect(uploadRank(op(`${k}:a`))).toBe(0)
            expect(uploadRank(op(`${k}:a`, "delete"))).toBe(3)
        }
        expect(uploadRank(op("shared_courses:c:abcdefghijkl:a"))).toBe(0)
        expect(uploadRank(op("shared_courses:c:abcdefghijkl:a", "delete"))).toBe(3)
        for (const k of ["items", "cards", "quotes", "study_sessions", "achievements"]) expect(uploadRank(op(`${k}:a`))).toBe(1)
        expect(uploadRank(op("shared_items:p:abcdefghijkl:a"))).toBe(1)
        expect(uploadRank(op("profile"))).toBe(1)
        for (const k of ["marks", "space_prefs", "card_state", "card_reviews"]) expect(uploadRank(op(`${k}:a`))).toBe(2)
        expect(uploadRank(op("items:a", "delete"))).toBe(1)
    })

    it("SPACE_KINDS is the kinds with a shared store", () => {
        expect(KIND_LIST.filter((k) => KINDS[k].shared).sort()).toEqual(["cards", "courses", "decks", "items"])
    })

    it("kindOfKey names the kind of a pending key, a shared key's kind too", () => {
        expect(kindOfKey("items:a:b")).toBe("items")
        expect(kindOfKey("shared_courses:c:abcdefghijkl:x")).toBe("courses")
        expect(kindOfKey("shared_items:p:abcdefghijkl:a:b")).toBe("items")
        expect(kindOfKey("profile")).toBeNull()
        expect(kindOfKey("nonsense:a")).toBeNull()
    })

    it("each kind has a backup place; the personal ones have distinct keys", () => {
        const keys = KIND_LIST.map((k) => KINDS[k].backup).filter((b) => b.section === "personal").map((b) => b.key)
        expect(new Set(keys).size).toBe(keys.length)
        expect(KIND_LIST.filter((k) => KINDS[k].backup.section === "space").sort()).toEqual(["marks", "space_prefs"])
    })
})
