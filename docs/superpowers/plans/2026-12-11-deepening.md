# Deepening Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn six shallow, spread-out clusters into deep modules, each with one small interface that tests run against: the Buddy ledger, the AI allowance, record kinds, the kept run, space access, and (if still worth it) the item view.

**Architecture:** Each part is its own branch cut from `dev` and its own PR into `dev`. Part 2 is stacked on Part 1. Each part keeps behaviour the same, except the bug fixes and changes listed under Decisions, which go in their own commits. Tests at a new module's interface replace the tests of the small helpers it absorbs.

**Tech Stack:** Cloudflare Worker (plain JS, D1) with `@cloudflare/vitest-plugin`; React + TypeScript front end, IndexedDB store, Vitest (jsdom), and `node --test` with fake-indexeddb.

**Spec:** the architecture review (`%TEMP%/architecture-review-20261211.html`, not kept in the repo) and the decisions below. Vocabulary: `GLOSSARY.md`.

## Decisions (agreed 2026-12-11)

1. One plan. One branch and PR per part, into `dev`. Nothing goes to `main` without George's yes.
2. Order: Part 1 (ledger), 2 (allowance), 3 (record kinds), 4 (kept run), 5 (space access), 6 (item view).
3. This plan runs before the remaining tasks of the study-buddy and ai-practice plans. `AGENTS.md` lists it as active while it runs.
4. Refactors keep behaviour the same. These bugs are fixed, each in its own commit, and each named in the PR: the give-back code lists that drifted apart; `extrasToday`'s `gameplay: !!s`; a stale tab's pause or skip overwriting the kept run.
5. Replace tests, don't add layers on top.
6. Ledger `source` strings already stored keep their exact format. No migration.
7. Every run action reloads the kept run, applies to that copy, and saves it. The tab's in-memory run is thrown away.
8. AI reads (outline, school calendar, schedule) count neurons against the ceiling and are refused at it. Every AI kind uses one give-back list of 4 codes.
9. Space access covers the copied membership SQL and the `putShared`/`removeShared`/`madeWithSpace` policy.
10. Record kinds are client only. The Worker's `validate.js`/`db.js` are untouched.
11. Tests for the files Parts 3 and 4 change move off `vi.mock("@/core/store")`, onto the real store (fake-indexeddb). Other mocked test files stay.
12. Part 6 runs only after a go/no-go with George.

## Global Constraints

- Commit messages: no `Co-Authored-By` or any other trailer (`AGENTS.md`). Check each message before committing.
- Every file LF. Write non-ASCII text with the edit/write tools, not a shell, and run `npm run build` after.
- `npm run check` must be green before each PR.
- Don't push, merge to `main`, or touch remote D1 without George's explicit yes. No part adds a migration.
- The uncommitted `vitest.config.js` change (`--no-experimental-webstorage`) is George's. Leave it out of every commit.
- Use GLOSSARY.md terms in names and comments: ledger, source key, payment, kept run, record kind, AI allowance, give-back, neuron ceiling.

## Review Focus

1. **Item id containing `:`.** `item:c:<12-char space>:<id with colons>` must parse to the whole id. Test: Task 1.1 `parseSource` round-trip with id `a:b:c`.
2. **Two reconciles at once.** The payment insert must stay safe to run twice. Test: Task 1.2 "a second reconcile with the first one's payments in the ledger pays nothing".
3. **A stale tab acting after another tab logged the run.** The action must not bring the run back. Test: Task 4.1 "act on a run another tab logged returns gone and leaves the kept run empty".
4. **The neuron ceiling reached during a read.** A read that was already running finishes, and the next one is refused with 429 `ai_busy`. Test: Task 2.1 "open refuses at the ceiling".
5. **A new record kind left out of `STORES`.** The IndexedDB upgrade would never create its store. Test: Task 3.1 "every kind and shared store is in STORES".

---

## Task 0: Start

**Files:** Modify `AGENTS.md` (Plans section).

- [ ] **Step 1:** `git switch dev && git pull --ff-only`, then `git switch -c deepen-1-ledger`.
- [ ] **Step 2:** In `AGENTS.md` → Plans, add this plan as the first active plan: "runs first; the two below resume after it". Commit `GLOSSARY.md` together with it: "Docs: the deepening plan and a glossary".

---

## Part 1: Buddy ledger (branch `deepen-1-ledger`)

### Task 1.1: Source keys and the may-raise rule in `worker/ledger.js`

**Files:**
- Create: `worker/ledger.js`
- Test: `test/ledger.test.js`

**Interfaces (Produces):**
- `SOURCE`: builders, each returning a string in today's exact format.
  - `session(id)` → `session:<id>`
  - `item(key)` → `item:<key>`, where key is `u:<id>` or `c:<space>:<id>`
  - `streak(day)`, `cards(day)`
  - `claim(tier)`
  - `grade(step, key)` → `<step>:<key>`, step `grade80`|`grade90`
  - `buy(sku, level)`
  - `buyAi(day, n)` → `buy:ai:<day>:<n>`
  - `admin(now, nonce)`
- `parseSource(source)` → one of:
  - `{kind:'session', id}`
  - `{kind:'item', scope:'u'|'c', spaceId?, itemId}`
  - `{kind:'streak'|'cards', day}`
  - `{kind:'claim', tier}`
  - `{kind:'grade', step, key}`
  - `{kind:'buy', sku, level}`
  - `{kind:'buyAi', day, n}`
  - `{kind:'admin'}`
  - `{kind:'unknown'}`
- `mayRaise(kind)`: true for `session` and `cards` only.
- `RAISE_SQL`: the `ON CONFLICT … WHERE` clause, built from `mayRaise`, for use by Task 1.2.
- `dayOf(ms, tz)`: moved here from `buddy.js`. `buddy.js`, `admin.js` and `study-ai.js` import it from `ledger.js`.

- [ ] **Step 1: Write the failing tests** in `test/ledger.test.js`:
  - `parseSource(SOURCE.x(...))` round-trips for every builder;
  - `parseSource('item:c:abcdefghijkl:a:b:c')` deep-equals `{kind:'item', scope:'c', spaceId:'abcdefghijkl', itemId:'a:b:c'}`;
  - `parseSource('item:u:r-x')` gives `itemId 'r-x'`;
  - `mayRaise('session') && mayRaise('cards') && !mayRaise('item') && !mayRaise('streak')`.
- [ ] **Step 2:** `npx vitest run --project workers test/ledger.test.js` should FAIL because the module is missing.
- [ ] **Step 3:** Implement. `parseSource` handles item scope by the 12-character space id, as `itemIdOf` does today (`buddy.js:184`).
- [ ] **Step 4:** Run again. Expected: PASS.
- [ ] **Step 5:** Commit: "Ledger: source keys built and read in one module".

### Task 1.2: `owed`: everything the ledger owes, as one pure function

**Files:**
- Modify: `worker/ledger.js`
- Modify: `worker/buddy.js` (reconcile L235-329; delete `itemIdOf`; move the pure helpers L30-173 except `xpOf` and `healthOf`)
- Test: `test/ledger.test.js`, `test/buddy-engine.test.js`

**Interfaces:**
- Consumes: Task 1.1.
- Produces: `owed({ settings, now, sessions, personal, marks, grades, reviews, owned, ledger })` → `{ pay, counted, minutesByDay, reviewsByDay, cardsByDay, streak, finished }`.
  - The inputs are the row arrays `reads()` returns today, plus the settings row `s`.
  - `pay` is an array of `{source, amount, day}`, exactly what reconcile pays today.
  - `owed` owns every pay-once rule now in the caller:
    - the `paidIds`/`personalIds` sets;
    - the per-day `used` tally;
    - `lastStreak`;
    - the `on_at` filters;
    - the cards raise filter.
  - It reads ledger sources only through `parseSource`.
- Produces: `payStmt(db, userId, pay, now)`: the INSERT … `RAISE_SQL` statement, or null when `pay` is empty.
- Produces: `paidItemIds(rows)` (XP's `earned`) and `claimedTiers(rows)`.
- `countSessions`, `sessionAwards`, `holdToDay`, `gradeAwards`, `finishAwards`, `cardAwards`, `streakAwards` and `levelAt` become internal to `ledger.js`. They are not exported.

- [ ] **Step 1: Write failing `owed` tests**, one per audited rule, each built from plain rows:
  - "a finish pays once per item when it moves from `u:` to `c:`";
  - "personal finishes stop at PERSONAL_FINISH_LIMIT a day and reviews have their own REVIEW_FINISH_LIMIT";
  - "one streak payment per day across zones" (a ledger holding `streak:2026-12-10`, now in a zone where it's still 12-10);
  - "a day's session coins hold to the day's worth in either arrival order";
  - "a grade an item brought from your own list pays nothing";
  - "a finish completed before on_at never pays".
- [ ] **Step 2: Write the idempotency test** (Review Focus 2): `const a = owed(x)`, then `owed({ ...x, ledger: [...x.ledger, ...a.pay.map(withAt(now))] }).pay` deep-equals `[]`. Run it for each case above.
- [ ] **Step 3:** Run the tests. Expected: FAIL.
- [ ] **Step 4:** Implement `owed`, `payStmt`, `paidItemIds` and `claimedTiers`. Reconcile becomes: settings → `reads()` → `owed` → batch [`payStmt`, `reconciled_at` update, ledger read] → state from `xpOf`/`healthOf`.
- [ ] **Step 5:** Replace the tests. Delete the `buddy-engine.test.js` cases for the helpers that are now internal, once each behaviour is covered by an `owed` case. Keep the `xpOf` and `healthOf` cases.
- [ ] **Step 6:** `npx vitest run --project workers test/ledger.test.js test/buddy*.test.js`. Expected: PASS.
- [ ] **Step 7:** Commit: "Ledger: owed decides every payment; reconcile reads, decides, writes".

### Task 1.3: Every ledger write goes through `ledger.js`

**Files:**
- Modify: `worker/ledger.js`
- Modify: `worker/buddy.js` (`claimTier` L366, `buy` L450-460, `buyAiUse` L479-483, `aiBoughtToday` L423)
- Modify: `worker/admin.js:253`
- Test: `test/ledger.test.js`

**Interfaces (Produces):**
- `spendStmt(db, userId, { source, cost, day, now, also })` → the guarded spend INSERT. `also` is `{sql, binds}` for the extra condition: the owned-level check for upgrades, the bought-today count for AI.
- `grantStmt(db, userId, coins, day, now)` → the `SOURCE.admin` earn row.
- `claimStmt(db, userId, tier, reward, day, now)` → the DO NOTHING insert.
- `balanceStmt(db, userId)` → `SELECT COALESCE(SUM(amount),0) AS coins`.
- `aiExtrasBought(db, userId, { day, began, beganDay })` → `{ n, counted }`: the `buy:ai:*` query from `study-ai.js:91`.

- [ ] **Step 1:** Write failing D1 tests on `env.DB`:
  - "spendStmt writes nothing when the balance is short";
  - "two spends of the same source write one row";
  - "grant then balance sums".
- [ ] **Step 2:** Run. Expected: FAIL. Then implement and point every caller at the new statements. After this, `grep -n "buddy_ledger" worker/*.js` should match only `ledger.js` and `buddy.js`'s `reads()`.
- [ ] **Step 3:** `npm run check`. Expected: green. Commit: "Ledger: one writer for earns, spends, claims and grants".
- [ ] **Step 4:** Open a PR from `deepen-1-ledger` into `dev`. In the PR body, name the review-focus cases.

---

## Part 2: AI allowance (branch `deepen-2-allowance`, cut from `deepen-1-ledger`)

### Task 2.1: `worker/allowance.js`: open, claim, settle

**Files:**
- Create: `worker/allowance.js`
- Modify: `worker/study-ai.js`. Caps, usage and the ceiling move out (L18-113). `generateCards` keeps the provider slot and `cardRequest`.
- Modify: `worker/limits.js`. Delete `limitOutline`, `giveBackOutline` and `readsLeft` (L145-163).
- Modify: `worker/api.js`. `aiRead` (L213-258) uses the allowance, and its `GIVEN_BACK` goes.
- Modify: `worker/buddy.js`. Import `readCaps` from `allowance.js`.
- Test: create `test/allowance.test.js`. Move the give-back and window cases from `test/limits.test.js` and `test/study-ai.test.js`.

**Interfaces (Produces):**
- `GIVEN_BACK`: one set: `outline_quota`, `outline_unavailable`, `ai_timeout`, `outline_unreadable`.
- `openAllowance(env, userId, kind, now)`, where kind is `'reads'|'cards'`. It refuses at the neuron ceiling: 429 `{error:'ai_busy'}` for reads, 429 `{error:'study_ai_busy', paste:true}` for cards. It returns a ticket:
  - `claim()` spends one use or throws the kind's cap error: reads as today's `rateLimited(wait,'outline_limit')`, cards as today's 429 `study_ai_cap {retryAfter, extra, paste}`.
  - `usage.add(model, u)` takes a model call's tokens.
  - `done()` records the neurons. A cards run also counts one generation.
  - `failed(code)` → `Promise<boolean given>`. It gives the use back when the run was claimed, the code is in `GIVEN_BACK`, and `mayGiveBack(db, giveBackKind, userId)` allows it (`giveBackKind` is `outline` or `studyai`, as today). It records the neurons spent with no generation.
- `usesLeft(db, userId, kind, now)` → `{ left, limit }` for reads (`GET /api/ai/reads`). For cards, `{ left, resetAt }`.
- `readCaps`, `validateCaps`, `studyAiAdmin` move here unchanged. The usage JSON gains `byKind.<kind>` neurons. `generations` and `byProvider` count only card generations, as today.
- `neuronsOf(model, u)` with a price per model:
  - `@cf/openai/gpt-oss-120b`: 31 818 neurons per million tokens in, 68 182 out (today's numbers);
  - `@cf/meta/llama-4-scout-17b-16e-instruct`: 24 545 in, 77 273 out ($0.27 / $0.85 per M at $0.011 per 1 000 neurons). Check these against developers.cloudflare.com/workers-ai/platform/pricing before committing.
- Extras: `extrasToday` moves here and reads the ledger through `aiExtrasBought` (Task 1.3). Fix: `gameplay` becomes `s?.enabled === 1`, not `!!s`.

- [ ] **Step 1: Write failing tests** (D1 through `env.DB`, with a fake model tally):
  - "claim, then failed('ai_timeout'), gives the use back";
  - "the fourth failure in a day is not given back";
  - "reads: failed('outline_unreadable') gives the use back" (behaviour change, Decision 8);
  - "open refuses at the ceiling" (reads → 429 `ai_busy`);
  - "a read's neurons count toward the ceiling a card run sees";
  - "a row with enabled=0 means no extra offered on study_ai_cap";
  - the two existing extras-window cases, moved.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement `allowance.js`. Thread the usage tally into the reads:
  - `readOutline`, `readSchool` and `readSchedule` take `usage` in their options;
  - they pass `onUsage: (u) => usage?.add(MODEL, u)` (or `VISION_MODEL`) to `askJson` (`outline.js:248`, `schedule.js:188`).
  - In `aiRead`: open the allowance after `requireUser`, pass `claim: t.claim` and `usage: t.usage`, call `t.done()` on success, and set `given = await t.failed(code)` in the catch.
- [ ] **Step 4:** Commit the gameplay fix and the unified `GIVEN_BACK` as their own commits, each before the refactor commit.
- [ ] **Step 5:** Client: in `src/data/ai-read.ts`, add `ai_busy: "AI reading is busy for today. Try again tomorrow, or add it by hand."` to `AI_ERRORS`. Add a test in the existing ai-read test file for the message.
- [ ] **Step 6:** `npm run check`. Expected: green. `grep -n "GIVEN_BACK\|limitOutline" worker/*.js` should match only `allowance.js`.
- [ ] **Step 7:** Commit: "AI allowance: one claim, run, settle for every AI call; reads count neurons". Open a PR into `dev`, stacked on Part 1's PR. The body names the behaviour changes from Decision 8.

---

## Part 3: Record kinds (branch `deepen-3-kinds`, from `dev`)

### Task 3.1: `src/core/kinds.ts`

**Files:**
- Create: `src/core/kinds.ts`, `src/core/kinds.test.ts`
- Modify: `src/core/store.ts`. `Kind` (L11), `RawOf`, `normal`, `normalShared`, `normalSharedCards`, `sharedStoreOf`/`sharedCardStoreOf` (L89-90) and `applyPage` (L442-470) all read from kinds.
- Modify: `src/core/sync.ts`. `EARNS` (L30), `rank` (L196-199) and the put-break regex (L160) read from kinds.
- Modify: `src/core/api.ts`. `KINDS` and `SPACE_KINDS` (L171-172) come from kinds.
- Modify: `src/data/backup.ts`. `personal` is built from kinds. The format is unchanged and `BACKUP_FORMAT` stays 2.
- Modify: `src/core/shared.ts`. `SHARED_STORES` is derived from kinds, or re-exported from it.

**Interfaces (Produces)** (relative `.ts` imports only, so `node --test` can load it):
- `KINDS`: a record from each kind name to `{ normalize, shared, rank, earns, backup }`:
  - `shared`: `SharedStore | SharedCardStore | null`;
  - `rank`: `0 | 1 | 2`, the put rank (a delete of a rank-0 kind ranks 3);
  - `earns`: boolean;
  - `backup`: `{ section: 'personal' | 'space', key: string }`.
  It is declared `as const satisfies`.
- `type Kind = keyof typeof KINDS`. `store.ts` re-exports it, so importers stay the same.
- `KIND_LIST: Kind[]`.
- `SHARED`: a record from each shared store to `{ kind, writable, keepsClassTombstones, normalize }`:
  - `shared_items` is writable and keeps class tombstones;
  - `shared_courses` is writable;
  - `shared_decks` and `shared_cards` are not writable.
- `kindOfKey(pendingKey)` → `Kind | null`. A shared key maps to its kind, so `shared_courses:` → `courses`.
- `uploadRank(op: PendingOp)` → `0..3`, and `earns(op)` → boolean.

- [ ] **Step 1: Write failing table tests** in `kinds.test.ts`, one row per kind:
  - "every kind normalizes `{id:'x'}` to a row with id 'x'";
  - "every kind and shared store is in STORES" (imports `STORES` from `db.ts`; Review Focus 5);
  - "earns is exactly study_sessions, items, marks, card_reviews";
  - "course and deck puts rank 0, items and cards 1, marks/space_prefs/card_state/card_reviews 2, course and deck deletes 3";
  - "SPACE_KINDS is the kinds with a shared store".
- [ ] **Step 2:** `npx vitest run --project dom src/core/kinds.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement `kinds.ts`. Point store, sync, api, backup and shared at it.
  - `applyPage`'s two shared branches become one, using `SHARED[store].writable` for the pending check and `keepsClassTombstones` for the class-tombstone rule.
  - No regex over pending keys remains in `sync.ts`.
- [ ] **Step 4:** Make the hand-listed kind tests iterate `KIND_LIST`: `test/api-client.test.js` (the page check) and `test/local-store.node.mjs`.
- [ ] **Step 5:** Decision 11. If a touched file's test mocks `@/core/store`, move it to the real-store helper from Task 4.2. If Task 4.2 hasn't run yet, create the helper here.
- [ ] **Step 6:** `npm run check`. Expected: green. Commit: "Record kinds: one description per kind; store, sync, API and backup read it". Open a PR into `dev`.

---

## Part 4: Kept run (branch `deepen-4-kept-run`, from `dev`)

### Task 4.1: `src/core/kept-run.ts`

**Files:**
- Create: `src/core/kept-run.ts` (imports only `./timer.ts`, relative, no DOM)
- Modify: `src/data/run.ts`. `togglePause`, `skip`, `setPick` and `finish` go through the kept run. Delete `carriedOn`, `pick` and the `checking` flag. `clockOf` moves to kept-run.
- Test: `test/local-store.node.mjs` (two real connections, `first.meta` / `second.meta`)

**Interfaces (Produces):**
- Types `RoomLink` and `StoredRun` move here. `run.ts` re-exports them.
- `KeptSlot` is `{ get(): Promise<unknown>; set(run: StoredRun | null): Promise<unknown> }`.
- `slotOf(meta)` binds a `{get(key), set(key, v)}` meta to the key `"studyRun"`.
- `clockOf(run)`: the clock fields only.
- `act(slot, local, action, now)` → `{ outcome: 'running', run } | { outcome: 'gone' } | { outcome: 'replaced', run }`.
  - `action` is `{type:'pause'} | {type:'resume'} | {type:'skip'} | {type:'pick', courseId, itemId}`.
  - It reloads the kept run.
    - Missing → `gone`.
    - A different id → `replaced` with the kept run.
    - Otherwise it merges: a solo run takes `clockOf(kept)` over local, and a room run keeps local.
  - It applies the action: pause when already paused, or resume when running, is a no-op. Then it saves and returns `running`.
- `settle(slot, local, natural, now)` → `{ outcome: 'carryOn', run } | { outcome: 'log', run } | { outcome: 'gone' }`.
  - `carryOn` only when `natural`, the run is solo, and the merged clock is not done. That replaces `carriedOn`.
  - `log` returns the merged run for `run.ts` to log.
- `clear(slot, id)`: sets null only while the kept id is still `id`.
- In `run.ts`, `togglePause` decides the intent from the local state (paused → resume, else pause). `gone` drops the local run and emits `end` with no toast. `replaced` adopts the kept run and emits `start`.

- [ ] **Step 1: Write failing tests** in `test/local-store.node.mjs`, with both connections opened on one user:
  - "a stale tab's skip applies to the paused kept run and stays paused";
  - "a stale tab's pause on an already-paused kept run is a no-op";
  - "settle carries on when the other tab paused and the kept clock is not done";
  - "act on a run another tab logged returns gone and leaves the kept run empty" (Review Focus 3);
  - "a new run started in the other tab returns replaced".
- [ ] **Step 2:** `npm run test:local`. Expected: FAIL.
- [ ] **Step 3:** Implement `kept-run.ts` and rewire `run.ts`. The kept-run commit includes the stale-tab fix (Decision 4). Name it in the commit message: "Kept run: every action reloads the kept copy, so a stale tab's pause or skip no longer overwrites it".
- [ ] **Step 4:** Run `npm run test:local`, then `npx vitest run --project dom src/data src/components/focus`. Expected: PASS.

### Task 4.2: Timer tests on the real store

**Files:**
- Create: `src/test/real-store.ts`. It runs `import "fake-indexeddb/auto"`, and exports `openRealStore()`, which opens `@/core/store` for a fresh `test-<n>` user and returns it, and `closeRealStore()`.
- Modify: `src/data/study-timer.test.ts`, `src/components/focus/focus-screen.test.tsx`, `src/components/study/timer.test.tsx`, `src/data/room.test.ts`. Each drops its `vi.mock("@/core/store")`.
  - Failure injection uses `vi.mock("@/core/store", async (orig) => ({ ...await orig(), saveStudySession: vi.fn(...) }))` around the real function.
  - The tests read `store.data.study_sessions` and `store.meta`, not `fake.*`.

- [ ] **Step 1:** Write the helper, then move `study-timer.test.ts` and run it. Expected: PASS with the same case count as before.
- [ ] **Step 2:** Move the other three files the same way and run them. Expected: PASS.
- [ ] **Step 3:** `npm run check`. Expected: green. Commit: "Timer tests run on the real store". Open a PR into `dev`.

---

## Part 5: Space access (branch `deepen-5-access`, from `dev`)

### Task 5.1: One membership check, rendered with any bind slots

**Files:**
- Modify: `worker/access.js` (the guard builder, L26-40)
- Modify: `worker/leaving.js`. Replace `EDITOR` (L283), `LEAVING` (L168), the owner half of `REMOVING` (L169) and `MEMBER_LIVE` (L244).
- Modify: `worker/projects.js`. Replace `OWNER_HERE` (L131-133), the `lv` check (L99) and `ACTOR_OWNS` (L100).
- Modify: `worker/invites.js`. Replace the member and owner checks at L30, L53, L58, L77.
- Modify: `worker/api.js`. `putShared`/`removeShared` (L96-130) use the policy below, and `madeWithSpace` moves to `access.js`.
- Test: `test/access.test.js`

**Interfaces (Produces):**
- `spaceGuard(need, { space = '?', user = '?', alias = 'gm' } = {})` → an SQL string.
  - `need` is `'member' | 'writer' | 'editor' | 'owner' | 'keeper' | 'nonOwner'`. `nonOwner` means a live member whose role is not owner, archived or not.
  - Every need joins `spaces` for a live space.
  - `memberGuard`, `writerGuard`, `editorGuard`, `ownerGuard` and `keeperGuard` keep their `(spaceId, userId) → {sql, binds}` shape and are built on it.
- `sharedWrite(space, table, id, op, revision)` → `'editor' | 'memberTask'`.
  - `space` is a `roleOf` result and `op` is `'put' | 'delete'`.
  - It throws 403 `archived`, or 403 `forbidden`, exactly as `api.js` does today.
- These are left alone on purpose: the event checks (`deleted_at = ?8`, `joined_at = ?8`), `CLOSING`'s count, and `accounts.js`. They check events, not access.

- [ ] **Step 1: Write failing tests:**
  - A D1 table test. Seed one space with an owner, an editor and a member, archived and not, and one deleted space. For each `need` × user × archived, `SELECT ${spaceGuard(need, {space:'?2', user:'?1'})} AS ok` gives the expected 0/1.
  - A plain table test of `sharedWrite` over role × kind × table × op × archived × (revision 0 with madeWithSpace).
- [ ] **Step 2:** `npx vitest run --project workers test/access.test.js`. Expected: FAIL.
- [ ] **Step 3:** Implement, and replace the copies.
  - Note in the commit: `LEAVING`, `MEMBER_LIVE` and the projects `lv` check now also require a live space. That only differs in a race with a space delete, which the earlier `assertAllowed` already turns into a 404.
- [ ] **Step 4:** `npm run check`. Expected: green, with `leaving`, `project-leave`, `invites`, `members`, `shared-routes` and `security` unchanged. `grep -n "FROM members AS gm" worker/*.js` should match only `access.js`.
- [ ] **Step 5:** Commit: "Space access: one membership check and one shared-write rule". Open a PR into `dev`.

---

## Part 6: Item view (go/no-go)

### Task 6.1: Decide

- [ ] **Step 1:** After Parts 1–5 merge, re-read `src/components/sheet/item-sheet.tsx`, `class-item-sheet.tsx`, `item-parts.tsx`, `src/data/item-edit.ts` and `src/data/marks.ts`. Count the logic still duplicated, and list the bugs fixed in only one sheet since 2026-11-01 (`git log -p` on both).
- [ ] **Step 2:** Bring George a short note: what an item-view module would hold, and its expected size. Ask go/no-go. If go, write Part 6's tasks in this plan before starting. If no-go and the reason should last, offer an ADR.

**Outcome (George, 2026-12-12):** no item-view module (`docs/adr/0001-no-item-view-module.md`). The sheets share about 35 lines of logic; the rest differs in drafts, marks, roles and stores. Instead, Task 6.2.

### Task 6.2: Shared sheet parts, and the class sheet refuses an end before the start (branch `deepen-6-item-parts`, from `dev`)

**Files:**
- Modify: `src/components/sheet/item-parts.tsx`. Add `StudyPlan`, `RepeatProp` and a fill-topics note helper.
- Modify: `src/components/sheet/item-sheet.tsx`. The study-plan block (about L288-302), the repeat control (about L219-237) and the fill-topics note (about L277-283) use them.
- Modify: `src/components/sheet/class-item-sheet.tsx`. Same: the study plan (about L182-196), the repeat control (about L254-272) and the fill-topics note (about L108-115). Also the end-time field (about L244).
- Test: the sheets' existing tests, plus one new class-sheet test.

**Interfaces (Produces):**
- `<StudyPlan plan={…} />`: renders the block both sheets render today, unchanged.
- `<RepeatProp …/>`: the repeat Segmented plus the Until select or DateInput, unchanged. Each sheet passes its own `set`.
- A fill-topics helper that returns the same three messages from the same inputs. Each sheet keeps its own save call (`editNow` or `editMark`).

- [ ] **Step 1:** Write a failing class-sheet test: "an end time not after the start is refused and says Ends before it starts". Copy the personal sheet's test of the same rule if there is one.
- [ ] **Step 2:** Move the three pieces into `item-parts.tsx` with no change in what renders or saves. The existing sheet tests must pass unchanged.
- [ ] **Step 3:** Port the personal sheet's end-time rule to the class sheet: refuse, don't rewrite; show the same status text. Do this in its own commit: "Class item sheet: an end time before the start is refused, as in the personal sheet".
- [ ] **Step 4:** `npm run check`. Commit the refactor as "Item sheets: the study plan, repeat control and fill-topics note are shared parts". Open a PR into `dev`.

---

## End

- [ ] When every part has merged into `dev`: in `AGENTS.md`, move this plan out of the active list. In `docs/PROJECT-OVERVIEW.md`, name the new modules (`ledger.js`, `allowance.js`, `kinds.ts`, `kept-run.ts`). Run `npm run check`, then commit.
