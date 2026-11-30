# Ajaia Docs

A lightweight collaborative document editor: create, rename, and edit rich-text documents,
import `.txt` / `.md` / `.docx` files, and share documents with other users as viewers or editors.

**Live URL:** https://ajaia-docs-h9fc.onrender.com (free tier: the first visit after ~15 min idle can take 30–60 s to wake up)  
**Source:** https://github.com/Fredjpl/ajaia-docs

## Demo accounts

All passwords are `password123`.

| Email | Notes |
|---|---|
| `alice@ajaia.test` | Owns the seeded "Welcome to Ajaia Docs" document |
| `bob@ajaia.test` | Has **editor** access to Alice's welcome doc |
| `carol@ajaia.test` | No access to anything at first — use her to test sharing |

The login page also has quick-fill buttons for each account.

**Suggested review flow:** sign in as Alice → create a doc, format it, share it with Carol
as *viewer* → log out → sign in as Carol → see it under **Shared with me**, read-only →
log back in as Alice, change Carol to *editor* → Carol edits it → as Alice, open
**History**: Carol's change is listed under her name and can be rolled back.

**To see live collaboration:** open the app in two different browsers (or a normal and a
private window), sign in as Alice in one and Bob in the other, and open "Welcome to Ajaia
Docs" in both. Each sees the other's avatar and caret; type in either and watch the
other update as you type, even when you both type at once.

## Features

- **Documents:** create, rename (inline title), edit, delete (owner only). Autosaves ~0.8 s
  after you stop typing; also **Save** button and `Ctrl/Cmd+S`. Save status is always visible.
- **Rich text:** headings (H1–H3), bold, italic, underline, strikethrough, bulleted and
  numbered lists, blockquote, links. Formatting is stored as sanitized HTML and survives reload.
- **File import:** `.txt`, `.md`, `.docx` up to 2 MB → becomes a **new editable document**
  (title from filename). Other types are rejected with a clear message. Stated in the UI.
- **Sharing:** owner shares by email with **viewer** or **editor** role, can change roles and
  revoke. Dashboard splits **My documents** vs **Shared with me** (with owner + role badge).
  Viewers get a read-only editor and banner; the API enforces the same rules (403/404).
- **Version history (stretch):** every document keeps snapshots of who changed what and
  when. Open **History** to preview any earlier version and restore it in one click.
  Rapid autosaves by the same person are folded into one snapshot (5-minute window), so the
  list stays readable. A restore is itself a version, so it can be undone. Viewers can browse
  history but not restore.
- **Live co-editing (stretch):** several people can type in the same document at the same
  time, Google-Docs style. Each keystroke reaches the other screens in ~20–100 ms
  (measured in the E2E test); concurrent edits are merged, never overwritten. You see who
  else is in the document ("Bob is editing" / "viewing") and their **named caret** where
  they're typing. Title changes sync too. Under the hood: operational transform on Quill
  Deltas, pushed over Server-Sent Events (see the architecture note).
- **Export (stretch):** **Export → Markdown (.md)** downloads a Markdown file (headings,
  bold/italic, lists; underline kept as `<u>`). **Export → PDF** opens the browser's print
  dialog with a print stylesheet that shows only the document, so you can *Save as PDF*.
- **Dashboard:** card grid with a text preview, **All / Owned by me / Shared with me** tabs,
  search across titles and body text, and drag-and-drop import.
- **Persistence:** SQLite (`data/app.db`), created and seeded automatically on first start.

Accessibility and polish: keyboard-friendly (skip link, focus management, visible focus,
`/` to search), loading/disabled states on every action, skeleton loading, clear inline
form errors, a proper delete confirmation, reduced-motion support, and a phone layout.

The UI was designed first as a Claude Design canvas (dashboard, editor, share dialog,
sign-in) and then implemented; screenshots are in [docs/screenshots/](docs/screenshots/).

## Run locally

Requires **Node.js 22.13+** (uses the built-in `node:sqlite`; developed on Node 24).
No native build tools or external services needed.

```bash
npm install
npm start            # http://localhost:3000
```

Optional env vars: `PORT` (default 3000), `DB_PATH` (default `./data/app.db`).
To reset all data, stop the server and delete the `data/` folder.

## Tests

```bash
npm test                          # 32 API tests (node:test + supertest, in-memory DB)
npx playwright install chromium   # first time only
npm run test:e2e                  # 9 Playwright browser tests against a fresh temp DB
```

See [docs/TESTING.md](docs/TESTING.md) for the requirement → test mapping.

## Deployment

The app is a single Node process, so any container host works. A `Dockerfile` and
`render.yaml` are included for **Render (free tier)**:

1. Push this folder to a GitHub repo.
2. In Render: **New → Blueprint** → select the repo (or **New → Web Service → Docker**).
3. Done — no env vars required. The DB is created and seeded on boot.

> Note: Render's free tier has an ephemeral disk and sleeps after inactivity, so data
> resets to the seed state on restart/redeploy and the first request may take ~30–60 s.
> For durable data, attach a persistent disk and set `DB_PATH` to a path on it.

## Project layout

```
src/
  server.js      entry point
  app.js         Express app: auth, documents, sharing, import/export, history
  collab.js      live co-editing: OT on Quill Deltas + Server-Sent Events
  db.js          schema, seed users, password hashing
  importers.js   .txt / .md / .docx → sanitized HTML
  exporters.js   HTML → Markdown
  sanitize.js    HTML allow-list
public/          vanilla JS single-page UI (Quill editor)
tests/api/       API tests
tests/e2e/       Playwright tests
docs/            plan, testing requirements, architecture, AI workflow, screenshots
```

## Status

**Working end to end:** everything listed under Features, locally and in tests.

**Incomplete / deliberately out of scope:** offline editing, sign-up / password reset,
comments, images, multi-server scaling of live sessions (they live in one process).

**Next 2–4 hours:** see [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#what-id-build-next).
