# Term — project overview

A starting point for anyone, person or AI, new to this codebase. It says what the app
is, how it is built and where things live. The detail is in the documents it links to.

## What it is

**Term** is a web app for students to track their term: courses and their weekly class
timetable (day, time, room), and dated items: exams, quizzes, assignments, labs,
tutorials, office hours, tasks and projects. Around that core it has grades, a study
timer with study history, achievements, a school calendar, a calendar feed, AI import,
a Spotify player and an admin page.

- **Who uses it:** a small group of invited people. There is no sign-up page; the owner
  creates every account from the terminal or from the Admin page.
- **Live at:** https://rounds.termanitor07.workers.dev (Cloudflare free plan, no custom domain).
- **Names:** people see **Term**. It started as a med-school tracker called **Rounds**,
  and that name is still used inside: the Worker, the D1 databases (`rounds-v8` live), cookies,
  IndexedDB and CSS classes. The GitHub repo is `gvogas/medDashboard`.
- **Constraints:** everything has to fit Cloudflare's **free tiers**. That means no paid
  plan, no Cloudflare Access, no custom domain, and Workers AI is capped at 10,000
  neurons a day for the whole account.

## Features

| Area | What it does |
| --- | --- |
| Courses | Code, name, one of 12 colours, instructor, semester, archived flag, and a list of weekly meetings (Lecture/Lab/Seminar/Tutorial/PBL/Clinical, weekday, start, end, room). |
| Items | 8 types, each with its own set of statuses. Every item has a date, times, location, notes, a checklist, links, a grade and a weight, and can repeat weekly (office hours). |
| Views | **Week** (one band per day), **Month** (calendar of classes and deadlines), **All items** (sortable, filterable table), **Study**, **Music**, **Admin** (admins only). Under 700px the Week page is an **Agenda** by default: days from today, empty runs folded into "Nothing until …", with an Agenda \| Week switch kept per browser (`src/data/agenda.ts`). Small controls get a 44px touch area on touch screens (`.hit` in `src/index.css`). Each page has a small picture beside its name in the sidebar (`src/components/nav-icons.tsx`), and the card behind the current page slides to it. Under 700px a **bottom bar** (`src/components/phone-nav.tsx`) keeps Week, Month, Items and Study one tap away, with More opening the sidebar; New item, the study dock and the toasts sit above it (`--phone-nav` in `src/styles/shell.css`). Motion is in one stylesheet (`src/styles/motion.css`): controls ease between states, a page and a Study tab fade in when they replace another, tiles and lists arrive in turn, bars fill, menus open from where they hang; all of it is CSS and none of it runs under `prefers-reduced-motion`. |
| Up next and crunch | The Week opens with **Up next**: at most 7 things to do now (`src/core/next.ts`), scored by how soon each is due (overdue first, nothing more than two weeks out), what it is worth (its weight, or a default for tests, assignments and projects) and how far behind its exam prep is (`prepPace`). Lecture reviews come in once due. Each row has a reason ("Exam in 4 days · worth 30% · 8 topics left · ~2 a day"); tasks tick off in place, team tasks included, and the panel folds away. It leaves out hidden sources and keeps only your own project tasks. **Crunch** marks (`src/core/workload.ts`): two or more tests on a day, three or more exams in a week, or three or more weighted deadlines within 48 hours, as a band and day tags on the Week and the Month, and a hint when you save or re-date an item. |
| First-run setup | An account with no courses, items, classes or projects gets a short setup in place of an empty Week (`src/data/setup.ts`), after its first sync: a theme, a timetable and a course outline through Import with AI (or New course when that is switched off), then lecture reviews and a daily goal. Each step can be skipped; finishing or skipping saves `studyPrefs.setupDone`, so no device offers it again. |
| Stats | Four boxes: next exam or quiz countdown, open assignments, overdue, studied today against a goal and the streak. |
| Grades | Weighted average per course, what the remaining work needs to reach a target, and "what if" scores. A course can split its grade into **categories** ("Quizzes 20%, drop the lowest 2") and an item can count in one: its share is the category's weight divided equally among the items that count, after the lowest scores (real or what-if) are dropped, one scored item always kept. Items in no category keep their own weights. Each course has **credits** (3 when empty); the sidebar shows a credit-weighted **GPA** for the semester shown and overall, read off a grading scale (a 4.0 scale by default) each person edits in Settings → Study → Grading, with their own pass marks in place of 50/60/70 (`src/core/grades.ts`, `src/data/gpa.ts`). In a class the categories, credits and each item's category are class facts. |
| Semesters | A school calendar (1–4 semesters, special days: off, break, exams, swapped weekday) read from a PDF by AI. Courses belong to a semester. |
| Study | A flip-clock timer that runs a flow of study and break steps you build, or a preset (Classic 25/5, Deep 50/10, the theme's own, Sprint 15/3; replacing your own flow can be undone). A focus screen. On the Timer tab the Ready card stays in sight while the cards beside it scroll, and the **Study plan** card comes first (`src/components/study/plan-card.tsx`): today's topics for each upcoming exam as boxes to tick (a tick is the exam's own checklist step), Study this to point the timer at an exam, and the days after under Coming up. Today is a target fixed once for the day (`src/core/study-today.ts`, kept per browser by `src/data/study-plan.ts`), so ticking a topic finishes it instead of pulling the next one forward; everything else is planned from tomorrow. Sessions logged against a course or item. Streaks, a daily goal, a heatmap, history, spaced lecture reviews (an account setting, `studyPrefs.reviews`, so every device follows it), exam prep pacing, built-in and custom achievements (with an uploaded sticker), and an opt-in leaderboard. History ends with a **Term recap** per semester (the last 16 weeks without a school calendar): hours in all and per course, sessions, best day, longest streak, items completed by type, exams taken, and each course's grade with its letter and the range's GPA (`src/core/recap.ts`). |
| Themes | Six: Medicine, Computer Science, Law, Aviation, Sports, Engineering. Each has its own accent colour, sidebar picture (lab coat, badge, suit, jacket, jersey, vest), next-exam animation, wording and quote. All of them work in light, dark or follow-the-device. |
| Import | `.ics` calendars, CSV timetables, course outlines (PDF or Word), school calendars and class schedules (PDF or screenshot) read by Workers AI. A timetable PDF's days and times are read from its grid in the browser first, so the model only copies them; a room ending in a lone "L" (Omnivox's mark) is a lab. Everything goes through a preview where the person ticks what to keep. An outline's preview can go into **My courses**, into a class you own or edit (each row New, Changed, saying what it was, or Already there; Changed rows start unticked), or into a **new class** made from it on Import (`src/data/class-import.ts`). A timetable screenshot's grid is read from its pixels in the browser (`src/core/image-grid.ts`), so each class's day and times come from the picture and the model only copies the words in each numbered block; handwriting with no course code is dropped. The schedule preview matches courses you have by code or a close name, can replace their classes, and lets you change any class's kind, day, times and room, or which course it goes to. Every failed read is logged in Admin → Errors with its code, which the message on screen also shows. `npm run dev:fake-ai` runs the app with a fake Workers AI. |
| Calendar feed | A private `.ics` link that Google or Apple Calendar can subscribe to. It carries your classes with your layer on top and your team projects (their due dates, your tasks and everyone's), and leaves out whatever you hid with the sidebar's eye toggles. Open exams, quizzes, assignments, labs and team projects carry alerts a day and an hour before (09:00 the day before an all-day one), unless `studyPrefs.alarms` is off; Apple Calendar shows them, Google Calendar ignores alerts in subscribed feeds. |
| Morning digest | Each device can turn on a push notification (Settings → Connections → Reminders): sent by an hourly cron between 07:00 and 09:59 in the device's time zone, only when something is due today or tomorrow, or overdue. The push carries no payload and is signed with VAPID (an ES256 JWT made with WebCrypto, `worker/push.js`); the service worker fetches `GET /api/digest` and shows it. Off unless the three `VAPID_*` secrets are set. |
| Undo and export | Every delete of your own can be undone from its toast for 6 s: items, courses (with their items), sessions, achievements and quotes are only hidden until then, and a checklist step, a type of your own and the school calendar are put back. Settings → Account → Data downloads a JSON backup (your rows, each class and project apart, edits not yet synced and saved conflicts) or your items as CSV, built in the browser (`src/data/backup.ts`). |
| Spotify | Each person connects their own account. Now playing, controls, search, playlists, queue and volume. The tab itself can play music through the Web Playback SDK. |
| Shared classes | Open to everyone signed in. A class is a shared space with its own course and items. Make one blank, from a course outline, or by converting a course (all in the **+ New** menu, beside New course), invite by username or a join code, roles (owner, editor, member). Each person keeps a private layer on it: marks on its items (status, grade, weight, notes, checklist, hidden) and prefs (colour, target, term, archived). Leaving keeps a copy of the class as your own course by default. The owner removes members (they keep a copy), archives the class (read-only for everyone, members still managed) and deletes it once nobody else is in it. A class item an editor deletes stays with whoever has something on it, marked *Removed from … by …*, until they **Keep as mine** or **Dismiss** it (editors can **Restore** it for everyone). Editors share one of their own items filed under the class with it. Deleting an account hands its classes on. The sidebar's eye toggles hide a course, a class or *Personal items* from the Week, the Month and the calendar feed (All items, grades and stats still count them). A class keeps a copy of its owner's school calendar; someone joining without one is offered it. |
| Team projects | Open to everyone signed in (since Stage 10). **New team project** in **+ New** makes one, on its own or belonging to an item of a class you are in (its date follows the item's). Invitees join as editors. The project sheet has **Tasks** (owners and editors add, edit, assign and delete; members claim a task nobody has and complete what is theirs or everyone's), **Members** and **Activity**; the owner links or unlinks the assignment, archives, hands on, and deletes it by typing its name; anyone else leaves (their tasks become unassigned, their notes there go, nothing is copied). 200 live tasks per project. A **Projects** group in the sidebar lists them, each with a progress ring and an eye that hides it from the Week and Month. In the views (Stage 9): the Week and the Month show a project's due date and only the tasks assigned to you or to everyone; a project linked to a class assignment due the same day folds into the assignment's chip ("Team · …"). Ticking a team task there completes it for the team (or a toast says why not). Stats count your open and overdue tasks, achievements the tasks you completed, and the Study pickers offer a "Team · <name>" course per project, of your tasks. All items has a **Source** filter (Personal, a class, a project) and says who has each task. A task opens in its own card (**Team** and **Yours**). The project sheet shows progress ("12 / 18 · 67%"), each member's workload in the assignee picker, the linked assignment for those who hold its class (with **Use this date** when the dates drift, or "Linked assignment removed"), and the tasks you hid. The calendar feed carries each project's due date ("Team · <name>") and your tasks and everyone's ("<name> · <task>"). The inbox tells you of a task given to you or to everyone, its completion, new and deleted tasks, a removal and a deleted project. |
| Inbox and activity | A bell in the top bar, for everyone, with the unread count (`99+` past 99) opens the **inbox**: your invites, with Accept and Decline, then what others did that concerns you (new, deleted and moved items, class times, archiving, and anything about you, such as a role change or a removal), newest 50, readable offline from the last copy. Opening it marks everything read. A class sheet's **Activity** tab shows the class's whole history, 30 at a time with Show older. Activity is kept 90 days; the count comes with each sync, nothing is pushed. The inbox replaced the sidebar's Invites row and sheet. |
| Study Buddy | Opt-in (Settings → Study → Gameplay). A pixel buddy for each theme, drawn in code (`src/core/buddy-art.ts`), hatches and evolves through seven ranks with timed study and finished items, and its mood shows health (missed labs, open assignments, idle days). Coins are worked out by the Worker on each read of `GET /api/buddy` and kept in `buddy_ledger`; ranks are claimed for coins. The Buddy page (key 6) and a header badge show it; only the person sees it. Spec: `docs/superpowers/specs/2026-10-14-study-buddy-spec.md`. |
| Flashcards | Study › Cards (`src/components/study/cards.tsx`, `src/data/cards.ts`): decks grouped by course or class, each deck with what is due today, a bar of new, learning and known cards (known from a three-week interval), and its own Review beside the group's and Review all. Scheduling is a simplified SM-2 run in the browser (`src/core/srs.ts`), so review works offline. **Make cards with AI** (`generate.tsx`, `src/data/study-ai.ts`) takes a class's items, files (PDF, PowerPoint, text; dropped or picked), pasted notes or a topic, and makes cards two ways: Generate here (Workers AI, a few a day, `worker/study-ai.js`) or Use your own AI (copy the prompt into any chat, paste the answer back). The form says how much of long material each way reads before anything is sent, and after saving offers to review the new cards. |
| Admin | Overview (free-plan usage meters, traffic and health), Accounts, Errors, Audit log, a site-wide Announcement banner, and Maintenance. |
| Maintenance mode | Admins switch a feature off while they work on it (week, month, all items, study, music, import with AI, shared classes and projects), with a message. Personal data and sync never stop. `worker/maintenance.js`. |
| Offline / PWA | Local-first: an IndexedDB store (version 6). It can be installed to the home screen and works with no connection. |

## Architecture

One Cloudflare Worker serves both the static front end and the API, in front of a D1
(SQLite) database.

```mermaid
flowchart LR
  B[Browser<br/>React SPA + IndexedDB] -->|/api/*| W[Worker<br/>worker/index.js]
  B -->|everything else| A[Static assets<br/>dist/client]
  W --> D[(D1: rounds-v8)]
  W --> AI[Workers AI]
  W --> S[Spotify Web API]
  W --> CF[Cloudflare GraphQL analytics]
  C[Crons: hourly digest, nightly purge 03:00 UTC] --> W
  W --> P[Browser push services]
```

- **Front end:** React 19 + TypeScript, built by Vite 8 and styled with Tailwind 4 plus
  plain CSS (`src/styles/`). Fonts are self-hosted: Source Serif 4, IBM Plex Sans and
  IBM Plex Mono. Animation is CSS, plus framer-motion for dragging types into order (it
  loads with All items, not on the first screen). It is a single-page app.
- **Back end:** plain JavaScript (ES modules) in `worker/`, with no framework. Routes are
  a regex table in `worker/api.js`.
- **Database:** Cloudflare D1. The schema is one file, `migrations/0001_schema.sql`,
  with the later migrations (`0002_spaces.sql` to `0009_friend_cancel.sql`) folded
  in for the move of `rounds-v7` into a fresh `rounds-v8`, the live database.
- **AI:** Workers AI. `@cf/openai/gpt-oss-120b` reads text (outlines, calendars,
  schedules) and `@cf/meta/llama-4-scout-17b-16e-instruct` reads screenshots. Both
  share a limit of reads per person per day.
- **Hosting/deploy:** `wrangler.jsonc`. The **Deploy** workflow (`.github/workflows/deploy.yml`)
  runs checks, secrets, a restore point, remote D1 migrations, a database check, then
  `wrangler deploy`. Cloudflare's own Git build must stay off, since it would deploy the code
  before the migrations. **Paused since 2026-11-02:** every workflow runs only by hand, so a
  push to `main` deploys nothing; deploy with `npm run deploy` (see `docs/DEPLOYING.md`).
- **CI:** GitHub Actions (`.github/workflows/check.yml`) runs `npm run check` (typecheck,
  tests, build), paused like the rest: run it locally before every push.
- **Browser suite:** `npm run e2e` (`e2e/run.mjs`) drives the whole app in Chromium against
  the local Worker with the fake AI: Study Buddy, the shop, a custom buddy, flashcards and
  their keyboard review, and AI cards both ways. It makes and deletes its own account, and
  fails on any page error; screenshots go to `e2e/out/`.

### Local-first sync (the core idea)

The UI always renders from **IndexedDB** in the browser, never directly from the server.

1. An edit writes the row and a pending operation to IndexedDB in one transaction.
2. Sync pushes pending operations with `PUT`/`DELETE`. Each request carries
   `If-Match: "<revision>"`, the optimistic concurrency check. A stale write gets a
   `409` and the person's version is kept as a "conflict" they can review in Settings.
3. Sync pulls with `GET /api/sync?v=3&cursors=<scope:seq,…>&sv=<space revision>`, in
   pages of up to 100 changes. SQLite triggers record every write in a `changes` table
   with an increasing sequence number and the row's **scope**: `u:<user>` for a person's
   own rows, `c:<space>` or `p:<space>` for a class or project. There is one cursor per
   scope: your own plus each space you belong to (up to 20). Scopes you have lost come
   back in `revoked`. A write to a shared row sends only the fields it changed, and they
   merge field by field (`src/core/shared.ts`). `v=2` is kept only for old open tabs.
4. Deletes are soft (`deleted_at`). The nightly cron hard-deletes tombstones older than
   30 days and moves the cursor floor forward. A client whose cursor is older than the
   floor gets `reset: true` and reloads.
5. Web Locks let only one tab sync at a time, and BroadcastChannel tells the other tabs
   to refresh.

The full protocol is in `docs/DATA-MODEL.md` under "Sync".

### Front-end structure

```
src/main.tsx        entry: boot() then React renders <App/>
src/boot.ts         wires controllers and page events once, before React mounts
src/bridge.ts       tiny pub/sub: notify() → hooks redraw (useSyncExternalStore)
src/core/           framework-free logic: IndexedDB (db.ts), store, sync, api client,
                    model/normalizers, dates, grades, school calendar, history, timer,
                    achievements, importers (ics, csv, plan), PDF text extraction and
                    timetable grids (pdftext.ts, timetable-grid.ts), Up next (next.ts),
                    crunch marks (workload.ts), the term recap (recap.ts), record kinds
                    (kinds.ts: one description per kind that store, sync, api and backup
                    read), the kept run (kept-run.ts: every run action reloads the run kept
                    in IndexedDB and applies to that copy)
src/data/           state + hooks + controllers on top of core: views selectors, ui state,
                    session, themes, study timer, Spotify engine, item/course edits, keyboard,
                    the inbox (inbox.ts: the unread count, the list kept offline, what each
                    activity row says and opens), team projects (projects.ts: tasks,
                    permissions, make, link, leave, delete), push.ts (the digest on this
                    device), gpa.ts, backup.ts (the export), agenda.ts, setup.ts, next.ts
src/components/     React UI: shell, sidebar (with sidebar-projects.tsx, the Projects group),
                    top bar (with inbox-bell.tsx), views/ (week, month, table, stats), sheet/
                    (side sheets for editing items, courses, settings, import, AI;
                    inbox-sheet.tsx, activity-list.tsx for a space's Activity tab,
                    new-project-sheet.tsx, project-sheet.tsx, task-row.tsx and
                    task-sheet.tsx, a team task's card), progress-ring.tsx (a project's
                    ring), study/, focus/, spotify/, admin/, sidebar-picture/ (the six SVG
                    pictures)
src/styles/         tokens.css (theme colours), base.css, shell.css, motion.css (easings,
                    transitions and entrances)
```

The pattern: the store and the UI state are plain mutable objects. Anything that
changes them calls `notify()`, and hooks in `src/data/` read snapshots through
`useSyncExternalStore`. Pure selectors such as `src/data/views.ts` work out what each
view shows and can be tested on their own.

### Back-end structure (`worker/`)

| File | Responsibility |
| --- | --- |
| `index.js` | Entry: `/api/*` goes to `handleApi`, everything else to static assets. Also `scheduled()`: the hourly morning digests and the nightly purge, told apart by the cron. |
| `api.js` | Route table, same-origin checks, error handling and logging. |
| `auth.js`, `password.js`, `throttle.js` | Signed session cookie (`rounds_session`), PBKDF2-SHA256 passwords, login lockouts. |
| `http.js` | Small HTTP helpers shared by every handler (`json`, body reading, `HttpError`, revisions). |
| `db.js`, `validate.js` | Row reads and writes by scope, revisions, the sync feed (v2 and v3), input validation. |
| `access.js` | Who may do what in a shared space. `spaceGuard` renders the one membership check (member, writer, editor, owner, keeper, non-owner) with any bind slots, run inside the statement that reads or writes; `sharedWrite` is the rule for writing shared rows. |
| `ledger.js` | The Buddy ledger: source keys, `owed` (everything the ledger owes, as one pure function) and every `buddy_ledger` write. |
| `spaces.js` | Spaces: limits, Worker-made ids, the space revision, making a class, its details, its copy of the owner's school calendar, roles and transfer. |
| `classes.js` | The class routes: making a class, members, invites, join codes, absorb, leaving and removal; a project's making, link and deletion go through them to `projects.js`. |
| `projects.js` | Team projects (spec §10), open to everyone: making one, linking it to a class item, leaving or removal (no copy: off every task's assignees), deleting it, the 200-task limit. |
| `leaving.js` | Leaving and removal (spec §13): detach (a copy of the class into your own scope), leave, remove, archive, delete a class, Keep as mine, share an item, handing classes on, the purge's auto-keep. |
| `invites.js` | Invites by username and join codes; the 20-spaces and 30-members limits ride in each statement. |
| `layer.js` | Your layer on a space: marks on its items and your prefs for it, both yours alone. |
| `activity.js` | Activity (spec §12): `noteStmt`, the row a member or space route writes in its own batch (the triggers in `0001_schema.sql` write the rest), and the reads: the inbox, its unread count, the read marker, a space's Activity tab. |
| `inbox.js` | The inbox routes: `GET /inbox`, `PUT /inbox/seen`, `GET /spaces/:sid/activity`. |
| `push.js` | The morning digest: VAPID signing, `push_subscriptions`, the push and digest routes, and the hourly `sendDigests`. |
| `maintenance.js` | Maintenance mode: stored in `app_meta`, sent with `GET /api/me`, enforced (503) for AI reads and shared classes. |
| `limits.js` | Per-user request rate limits. |
| `allowance.js` | The AI allowance: every Workers AI call opens a ticket here (claim a use, tally neurons, settle or give back), against the day's neuron ceiling. |
| `ai.js`, `outline.js`, `school.js`, `schedule.js` | Workers AI reads. They return JSON and **never save**; the browser previews and saves. |
| `calendar.js` | The private ICS feed (HMAC token): your courses and items, and your classes' with your layer, and your team projects' due dates and tasks (`feedRows`, `PROJECT_ROWS`). |
| `leaderboard.js` | Opt-in study leaderboard. |
| `spotify.js`, `spotify/` | OAuth, encrypted refresh tokens (AES-GCM, `SPOTIFY_TOKEN_KEYS`), Spotify API proxy. |
| `admin.js`, `accounts.js`, `analytics.js`, `errors.js` | Admin routes (`users.is_admin` checked on the server), what deleting an account removes, Cloudflare traffic analytics, the error log. |

### API surface (all JSON, under `/api`)

- **Session:** `POST /login`, `DELETE /session`, `POST /session/revoke-all`, `GET|PUT /me`
  (profile, settings, school calendar, announcement).
- **Data:** `GET /sync`, and `GET|PUT|DELETE /{courses,items,quotes,study_sessions,achievements}/:id`.
- **Shared classes:** `POST /spaces`, `GET /spaces/:sid`, `GET|PUT|DELETE /spaces/:sid/{courses,items}/:id`,
  `PUT /spaces/:sid/members/:uid`, `POST /spaces/:sid/transfer`, `POST|DELETE /spaces/:sid/invites…`,
  `POST|DELETE /spaces/:sid/code`, `POST /spaces/:sid/absorb`, `POST /spaces/:sid/{leave,archive,school}`,
  `DELETE /spaces/:sid`, `DELETE /spaces/:sid/members/:uid`, `POST /spaces/:sid/items/:id/keep`, `GET /invites`
  (old clients only), `POST /invites/:sid/{accept,decline}`, `POST /join`.
- **Team projects:** the same space routes by kind: `POST /spaces {kind:'project'}`, `POST /spaces/:sid/link`,
  `DELETE /spaces/:sid {confirm}`; tasks through `/spaces/:sid/items/:id`.
- **Inbox and activity:** `GET /inbox`, `PUT /inbox/seen`, `GET /spaces/:sid/activity?before=`; the unread
  count rides on the last page of `GET /sync?v=3`.
- **Your layer:** `GET|PUT|DELETE /marks/:sid/:itemId`, `GET|PUT|DELETE /space_prefs/:sid`.
- **AI reads:** `POST /outline`, `POST /school-calendar`, `POST /ai/schedule`, `GET /ai/reads`.
- **Calendar feed:** `GET|POST|DELETE /calendar`, `GET /calendar.ics?u=<userId>&t=<token>` (no session).
- **Leaderboard:** `GET|PUT /leaderboard`.
- **Push reminders:** `GET /push/key`, `POST|DELETE /push`, `POST /push/test`, `GET /digest?tz=`.
- **Spotify:** `/spotify/connect|callback|status|player|token|devices|search|playlists|queue|volume|…`.
- **Admin:** `/admin/*` (admins only).

### Data model (D1)

| Group | Tables |
| --- | --- |
| User data | `users` (account and profile: theme, coat, study flow and prefs, school calendar, `hidden_sources`, `grading`, `is_admin`), `courses` (meetings and grade categories stored as JSON columns, credits), `items` (with a grade `category`), `quotes`, `study_sessions`, `achievements` |
| Sharing | `spaces`, `members`, `invites`, `marks` (your layer on a class item), `space_prefs` (your colour, target, term and archive per class) |
| Activity | `activity` (what members did, from triggers on shared rows and from the member routes; 90 days), `inbox_seen` (how far each person has read) |
| Sync | `changes`, `sync_state` |
| Security | `login_throttle`, `request_limits` |
| Spotify | `spotify_tokens`, `spotify_oauth_states`, `spotify_refresh_locks` |
| Push | `push_subscriptions` (each device that gets the morning digest) |
| Study Buddy | `buddy_settings`, `buddy_ledger` |
| Admin | `error_log`, `admin_log`, `app_meta` (announcement, maintenance) |
| Views | `active_items`, `account_summary` |

Conventions:
- Courses and items are keyed `(scope, id)`; quotes, study sessions, achievements, marks
  and space prefs are keyed `(user_id, id)`. Ids are generated by the client (space ids
  by the Worker).
- Dates are local `YYYY-MM-DD` strings, times are `HH:MM`, and weekdays run 0–6 with
  Sunday as 0.
- Timestamps are milliseconds since the epoch.
- Small lists (meetings, checklists, links) are JSON columns with `CHECK` caps.
- Derived values (overdue, countdowns, hours, streaks, built-in achievements) are
  computed on the client and never stored.

Full column reference: `docs/DATA-MODEL.md`.

### Security model

- Every handler resolves the user from the signed cookie. Personal rows are read and
  written only in that user's own scope or `user_id`; another user's row returns `404`.
  Shared rows are guarded by live membership and role (`worker/access.js`) inside the
  same SQL statement, so there is no gap between the check and the write.
- Passwords use PBKDF2-SHA256 with sign-in lockouts. Cookies are `HttpOnly; Secure;
  SameSite=Lax`, and state-changing requests must be same-origin.
- `public/_headers` sets a strict CSP with a hash of the inline theme script in
  `index.html`. Run `npm run csp:update` after editing that script.

The details (lockouts, sessions, rate limits) are in `docs/DATA-MODEL.md`; secrets are in
`docs/DEPLOYING.md`.

## Repository map

```
index.html, src/, public/   front end (public/ = _headers, sw.js, manifest, icons)
worker/                     API Worker
migrations/                 D1 schema: 0001_schema (squashed, the only file)
scripts/                    add-user, build, check-db, check-secrets, csp-hash, move-db, spotify-key,
                            vapid-key
test/                       Worker/API tests (vitest in the Workers runtime, local D1, fake Spotify)
src/**/*.test.ts(x)         UI tests (vitest + jsdom + Testing Library)
design/                     prototypes and mockups (design/term-prototype.dc.html = the redesign's source of truth)
docs/                       PROJECT-OVERVIEW, DATA-MODEL, DEPLOYING, superpowers/ (specs and
                            plans), archive/ (finished one-off docs)
wrangler.jsonc              Worker config: assets, D1 binding, AI binding, vars, crons
```

## Commands

```sh
npm install
npm run db:local                 # apply schema to local D1
npm run user:add -- name --name "Name"   # local account (add --remote for live, --admin, --reset, --delete)
npm run dev                      # http://127.0.0.1:8787 (Vite with the Worker inside)
npm test                         # all tests (workers + dom + node)
npm run check                    # typecheck + tests + build (what CI runs)
npm run e2e                      # the browser suite against the fake AI (Playwright + Chromium)
npm run db:remote                # apply migrations to the live D1 by hand (the Deploy workflow does it on each push)
```

Deploying, secrets, accounts and database moves: `docs/DEPLOYING.md`.

## History in brief

1. **Sep 2026:** built as "Rounds", a vanilla-JS med-school tracker turned into a
   Cloudflare app (accounts, sync, PWA). Then Spotify, the study timer, achievements and
   the school calendar.
2. **Sep 27–28:** migrated to React + TypeScript + Vite, stage by stage.
3. **Sep 29–Oct 1:** the **Term redesign**, in seven stages: an editorial look, six
   themes, semesters and repeats, an item card, Study tabs, Music, and Import with AI.
4. **Oct 1:** Admin dashboard. The database moved to a fresh `rounds-v6` built from the
   squashed schema.
5. **Oct 5:** Maintenance mode. Collaboration Stage 1 (scope keys on courses, items and
   the change feed) with a move to a fresh `rounds-v7`.
   Stage 2: spaces, members and sync v3.
6. **Oct 6:** Stages 3 and 4 (main `3bb488a`): shared classes (make, convert, invite,
   join codes, roles) and the personal layer (marks, space prefs, hidden sources,
   absorb), for admins at first.
7. **Oct 9:** Stage 5 (main `d3df959`): leaving and removal. Stage 6 (main `9dc8ea8`):
   classes in the calendar feed, outline imports into a class or a new class, the class's
   school calendar offered to joiners, and shared classes open to everyone. No migration.
8. **Oct 18:** Stage 7 (main `bafcd0c`): inbox and activity. Migration
   `0005_activity.sql` (`activity`, filled by triggers on shared rows and by the member
   routes, and `inbox_seen`); the bell and inbox sheet replace the Invites row and sheet;
   a class's Activity tab; the unread count rides on each sync.
9. **Oct 18:** Stage 8 (main `54ef5fa`): team projects, for admins only. Making one
   (on its own or under a class assignment), linking, tasks with claiming and
   completing, the project sheet and the sidebar's Projects group, leaving, removal and
   deleting; account deletion takes the account off its tasks. Out of the views until
   Stage 9. No migration.
10. **Oct 19:** Stage 9 (main `8ca434f`): projects in the views, admins only.
    Your tasks and each project's date on the Week and Month (a project folds into its
    assignment's chip on the same day), ticking a team task there, Stats, achievements and
    the Study pickers, All items' Source filter, the task card, progress, workload, the
    linked assignment with **Use this date**, and the sidebar's ring and eye. No migration,
    no Worker change.
11. **Oct 19:** Stage 10 (main `3bd6e6f`; project events, projects in the feed,
    projects for everyone): collaboration complete. The calendar feed carries each team
    project's due date and your tasks and everyone's; the inbox's project events are
    checked through the routes (no code needed); team projects open to everyone; a task's
    inline Delete asks first. No migration.
12. **Oct 20:** Student upgrades (branch `student-upgrades`): reminders (alerts in the
    calendar feed, a morning push digest), Up next and crunch marks on the Week and the
    Month, grade categories with drop-lowest, credits, a GPA and an editable grading
    scale, lecture reviews synced to the account, Undo for every personal delete, a JSON
    and CSV export, a Sprint timer preset, a first-run setup, an Agenda for phones and
    bigger touch targets, and a term recap. Import with AI fixed for class schedules: a
    screenshot's grid is read from its pixels (`src/core/image-grid.ts`) and a PDF's from
    its lines, so days and times come from the page and the model only copies each block's
    words; courses you have are matched by code or a close name and their classes can be
    replaced; every class can be corrected in the preview; every failed read is logged with
    its code. Migrations `0006_push.sql` and `0007_grades.sql`; three optional `VAPID_*`
    secrets.

## Gotchas worth knowing

- **Remote migrations lag.** Git-triggered builds do not apply D1 migrations. A 500 on
  the live site usually means a migration has not been applied remotely.
- **`meta.changes` counts trigger rows.** Writes to shared `items` and `courses` also
  write `activity` (and `changes`) rows by trigger, so count a statement's own rows with
  `SELECT changes()`, never D1's `meta.changes`.
- **Line endings must stay LF.** CRLF changes the inline script's hash and breaks the CSP.
- **Workers AI quota is shared** with the live site. Keep tests that hit real AI to a
  minimum; the automated tests use fakes.
- **Vite processes are left behind on Windows.** After stopping dev or preview, a
  process can keep holding port 8787 or 8790 and serve old code. Kill it by port.

## Docs

| Doc | What it holds |
| --- | --- |
| `README.md` | Short intro and quick start. |
| `docs/DATA-MODEL.md` | Schema, API, sync and security. |
| `docs/DEPLOYING.md` | Operations: secrets, migrations, Git builds, accounts, Spotify, maintenance, database moves. |
| `docs/superpowers/specs/`, `docs/superpowers/plans/` | Design specs and implementation plans. Code comments that cite "spec §N" mean the shared-classes spec, `2026-10-02-shared-classes-design.md`. |
| `docs/archive/` | Finished one-off docs kept for history: `PLAN.md`, `API-REVIEW.md`, `RELIABILITY-UPGRADE.md`. |
