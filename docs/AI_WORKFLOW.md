# AI Workflow Note

## Tools used

- **Claude Code (Claude Opus)** in the Claude desktop app — planning, scaffolding, writing
  code and tests, running the test suites, and capturing screenshots via Playwright.
- **Playwright** (driven by the AI agent) to exercise the UI in a real browser.

- **Claude Design** (a design canvas in Claude) — mocked up the redesigned dashboard,
  editor, share dialog and sign-in screens before touching the UI code.

## Where AI materially sped things up

- **Design → code.** Mocking up four screens on a canvas first made the UI pass a matter
  of implementing a decided design rather than iterating on CSS in the browser.

- **Plan + test requirements first.** I had the agent write `docs/PLAN.md` (stack, data
  model, API, scope cuts) and `docs/TESTING.md` (requirement → test mapping) before any code.
  That kept the build focused on the assignment's actual requirements.
- **Boilerplate at speed:** Express routes, SQL schema, the sanitizer allow-list, CSS, and
  the share dialog were generated in minutes.
- **Test authoring:** API tests covering every access-control branch and Playwright flows
  for formatting/sharing — including generating a real `.docx` in-test with the `docx`
  library so the Word import path is actually exercised.

## What I changed or rejected

- **Rejected `better-sqlite3`** (the usual default) in favour of Node's built-in
  `node:sqlite` — avoids native compilation problems on Windows and on reviewers' machines.
- **Rejected a React + Vite setup** for the MVP: a build step adds failure modes without
  improving the reviewer's experience at this size.
- **Rejected storing Quill's semantic HTML export** (`getSemanticHTML`), which converts
  spaces to `&nbsp;`; stored Quill's native HTML instead, which round-trips cleanly.
- **Changed 403 → 404** for documents the caller has no access to, so ids aren't leaked.
- **Fixed an AI-introduced bug the E2E tests caught:** `.btn { display: inline-flex }`
  overrode the `hidden` attribute, so viewers could see the Share/Delete buttons. Added a
  global `[hidden] { display: none !important; }`. (The API already blocked the action,
  but the UI was misleading.)
- **Rejected "snapshot on every save"** for version history — with ~1 s autosave that
  would produce hundreds of near-identical versions. Snapshots are folded per author
  within a 5-minute window instead, and no-op saves are skipped.
- **Replaced my own first design for collaboration after using it.** The polling +
  conflict-banner version passed its tests but felt slow (up to ~4 s). I rewrote it as
  OT over Server-Sent Events and added a test that **measures** keystroke-to-screen latency
  (now ~20–100 ms) and has two users type simultaneously, asserting both screens converge
  to identical text.
- **Rejected a CRDT library (Yjs) and websockets** for that rewrite: Quill already ships
  `quill-delta` with `transform`, so central-server OT was ~200 lines with no new
  infrastructure; SSE avoids a websocket dependency and works through normal proxies.
- **Kept the server authoritative on content safety:** incoming Deltas are allow-listed
  (formats, no embeds, size caps) because derived HTML is shown to other users.
- **Rejected timestamp-based conflict detection** (`updated_at` has one-second precision);
  added a `revision` counter, which the OT protocol now uses as its version number.
- **Used a published UI/UX skill as a checklist, not as code.** I read the
  *ui-ux-pro-max* skill's rules from GitHub and audited the app against its CRITICAL/HIGH
  items (accessibility, interaction feedback, forms, navigation) instead of installing and
  running its scripts. Its palette/font suggestions were deliberately *not* adopted, since
  the existing design already fit and churning the look would add risk for no user gain.
  The audit's E2E fallout was itself useful: the new "Show password" button made
  `getByLabel('Password')` ambiguous, and a duplicate "New document" button in the empty
  state was renamed "Create your first document".
- **Adjusted the mock-ups when implementing:** the design used filter tabs only; the app
  keeps visible "My documents" / "Shared with me" headings under the tabs because the
  owned-vs-shared distinction is an explicit requirement.
- **Fixed a test-runner glitch:** `node --test tests/api/` doesn't resolve a directory on
  Node 24; switched to an explicit glob.

## How correctness, UX and reliability were verified

- **32 API tests** (`npm test`): auth, CRUD, validation, sanitization (XSS payloads),
  every sharing role transition, import of all three file types plus failure cases, and
  version history (folding, restore, permissions, cross-document id scoping), live
  co-editing over a real SSE socket (ordering, acks, concurrent-op transform, op
  sanitising, presence, cursors, resets), and Markdown export.
- **9 Playwright E2E tests** (`npm run test:e2e`): login, full formatting round-trip
  through a page reload, `.md` import, bad-file error toast, a two-user sharing flow
  (viewer read-only → upgraded to editor → edit persists), dashboard tabs + search, and
  version history restore surviving a reload, a **two-browser** collaboration test
  (presence, named remote caret, measured latency, simultaneous typing converging,
  formatting + title sync, persistence), and Markdown download. The live test was run 8×
  in a row to check for flakiness.
- **Visual review** of screenshots (`docs/screenshots/`) for layout, role badges and
  read-only states.
- I reviewed the access-control code path (`loadDocWithRole`, `requireOwner`) by hand,
  since that's where a subtle AI mistake would matter most.
