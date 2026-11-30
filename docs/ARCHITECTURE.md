# Architecture Note

## Shape

```
Browser (vanilla JS SPA + Quill)  ──fetch/JSON──▶  Express (single process)  ──▶  SQLite (node:sqlite)
                                  ◀── static ────  public/ + Quill dist
```

One Node process serves both the API and the static UI. No bundler, no separate frontend
build, no external services. `npm install && npm start` is the whole setup.

## What I prioritized and why

1. **The core loop works and is trustworthy** — create → edit → autosave → reload → reopen.
   Autosave is debounced, requests are serialized (no out-of-order overwrites from the same
   tab), unsaved state is always visible, and leaving the page flushes pending changes.
   This is what makes an editor feel usable; it got the most attention.
2. **Access control enforced on the server, mirrored in the UI.** Every document request
   resolves the caller's role (`owner` / `editor` / `viewer` / none) in one place
   (`loadDocWithRole`). No access returns 404 so document ids aren't enumerable. The UI
   reflects the role (read-only editor, hidden Share/Delete) but never relies on it.
3. **Stored HTML is sanitized server-side** with an allow-list matching what the editor can
   produce. Documents are rendered for other users, so this is the main XSS boundary — it
   applies to both edits and imports.
4. **Import is product-relevant:** a file becomes a new editable document, preserving
   headings/bold/italic/lists from Markdown and Word. Limits (types, 2 MB) are shown in
   the UI and enforced by the API.
5. **Tests at the two layers that matter:** API tests for access rules/validation (fast,
   precise) and Playwright for the real browser flows (formatting survives reload, viewer
   is read-only). The E2E suite caught a real bug (CSS overriding `hidden`, which showed
   the Share button to viewers).

6. **Stretch features, chosen for usefulness and kept small.** All three address the same
   real risk of a shared editor: people stepping on each other's work.

   **a. Version history with attribution.**
   It's the natural safety net for the two things this MVP already does — autosave and
   sharing with editors under last-write-wins. If a collaborator overwrites something, you
   can see *who* and *when*, preview it, and roll back. Design choices:
   - Snapshots live in `document_versions`. Autosave fires every ~second while typing, so
     consecutive saves by the same person within 5 minutes update one snapshot instead of
     creating hundreds. A different author, a pause, or a restore starts a new one.
   - Unchanged saves create nothing; a restore is itself a version (so it's undoable).
   - Same access rules as the document: anyone with access can browse, only owner/editors
     restore, and version ids are always looked up *within* the document id.

   **b. Live co-editing + collaboration indicators** (`src/collab.js`).
   A first version used 3-second polling, a 0.8 s autosave debounce and a "someone else
   changed this" conflict banner. In use, a remote change took up to ~4 s to appear, and
   two people typing at once kept hitting the banner, which isn't live collaboration.
   So it became real co-editing:
   - **Operational transform on Quill Deltas** (the classic central-server design used by
     Google Docs / ot.js). Each keystroke is sent as a Delta tagged with the revision it was
     based on. The server transforms it past any ops the sender hadn't seen, applies it,
     bumps the revision and broadcasts it. Clients keep at most one op in flight plus a
     buffer, and transform incoming ops against both. `quill-delta` provides
     `compose`/`transform`, so the OT core is about 40 lines rather than a framework.
   - **Server-Sent Events** for the push channel: one ordered stream per open editor that
     carries everyone's ops, the sender's own op as its acknowledgement, presence, cursors,
     title changes and resets. A single ordered channel means a client never has to
     reconcile an HTTP response against the stream. SSE is built into browsers, works through
     ordinary HTTP proxies and needs no websocket library. Client→server is plain POST.
   - **Delta is the canonical content**, persisted on every op; `content_html` is derived
     from it (`quill-delta-to-html` + the same sanitizer) for previews, history, export
     and search. Older docs without a Delta are converted by the first editor who opens them.
   - **Ops are sanitised server-side** (allow-listed formats, no embeds, size limits), so a
     malicious client can't inject anything the HTML path would have blocked.
   - Measured latency: **~20–100 ms** from keystroke to the other user's screen (E2E test),
     versus up to ~4 s before.
   - Remote carets (name flag, colour per user) and "is editing / is viewing" presence ride
     on the same stream.
   - Limits: live sessions are in memory in one process (fine for this scale; multi-server
     would need a shared op log such as Redis). Restore and whole-document PATCH replace the
     content and tell connected clients to reload.

   **c. Export.** Markdown via `turndown` on the server (with a rule for Quill's list
   markup). PDF via a print stylesheet + the browser's *Save as PDF*: no headless browser
   or PDF library on the server, and the output matches what users see.

   Chosen over AI writing features (reviewers would need paid API keys), comments
   (anchoring to changing text is a lot of scope), and extra roles (little value over
   viewer/editor here).
7. **Design before code for the UI pass.** The redesign (dashboard cards with previews,
   tabs + search, paper-style editor with a pinned toolbar, Google-Docs-like share dialog,
   one-click demo sign-in) was laid out first as a Claude Design canvas, then implemented.
8. **UI/UX audit against an explicit rule set** (the *ui-ux-pro-max* skill's priorities:
   accessibility and interaction first). Fixed what it flagged rather than restyling:
   - *Accessibility:* skip link; focus moves to the new page on every route change; a
     heading on the editor page; 3 px focus rings; filter buttons use `aria-pressed`
     (they're filters, not ARIA tabs); export menu uses plain links/buttons instead of a
     half-implemented `role="menu"`; errors linked to fields with `aria-describedby` +
     `aria-invalid`; `prefers-reduced-motion` respected everywhere.
   - *Interaction & feedback:* every async button disables and shows a spinner; press and
     hover feedback within 120 ms with no layout shift; skeleton cards while the dashboard
     loads (matters on a cold-starting free host); a styled delete confirmation
     replaces `window.confirm`; error toasts stay until dismissed (success toasts
     auto-dismiss after 4 s); empty states offer an action.
   - *Forms:* validate on submit with a specific message and focus on the bad field;
     input is never cleared on error; password show/hide.
   - *Navigation:* dashboard filter + search survive opening a document and coming back;
     `/` focuses search.
   - *Responsive:* checked at 375 px; the editor header drops secondary items on phones.
   - Deliberately not done: dark mode (the skill says to design it alongside light and test
     it separately, which is more than a pass), and a font change (Inter + Space Grotesk
     already matches its "tech SaaS" pairing).

## Key decisions & tradeoffs

| Decision | Why | Cost |
|---|---|---|
| SQLite via built-in `node:sqlite` | Zero native compile, single file, trivially seeded | Single-writer; ephemeral on free hosting |
| Store HTML (not Quill Delta JSON) | Portable, readable, imports land in the same format, easy to sanitize | Slightly lossy for exotic formatting; Delta would be needed for OT/CRDT later |
| Quill 2 editor | Mature, covers all required formatting, works without a bundler | Less extensible than ProseMirror/TipTap |
| Vanilla JS, hash routing | No build step to break; small surface | Would move to React/TS as the UI grows |
| Seeded users + opaque session cookie (scrypt hashes) | Real auth semantics with minimal scope | No sign-up/reset; sessions never expire server-side |
| OT on Quill Deltas over SSE (not CRDT/websockets) | Real simultaneous editing with ~200 lines and two small libs; SSE needs no extra infra | Single-process sessions; offline edits are not merged on reconnect (client resyncs) |
| Share by email, two roles | Clear intent, matches mental model from Google Docs | No link sharing, no groups |

## Deliberately deprioritized

Character-level simultaneous co-editing, comments, image upload, DOCX export, sign-up and
password reset, link-based sharing, dashboard pagination.

## What I'd build next (2–4 hours)

1. **Persistent hosting:** Postgres (or a persistent disk) so the live demo keeps data.
2. **Version diffs:** highlight what changed between two snapshots (history already exists).
3. **Comments** anchored to text ranges, shown in a side panel.
4. **Session expiry/rotation** and sort options on the dashboard.
5. Longer-term: Yjs-based real-time collaboration (would switch storage to CRDT updates).
