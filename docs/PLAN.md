# MVP Plan — Ajaia Docs

A lightweight collaborative document editor. Timebox: 4–6 hours. Bias: depth in the
core loop (create → edit → save → share → reopen) over breadth.

## Stack (chosen for speed + zero paid dependencies)

| Layer | Choice | Why |
|---|---|---|
| Server | Node 22+ / Express 4 | Small, well known, one process serves API + static UI |
| DB | SQLite via built-in `node:sqlite` | No native build step, single file, easy to seed |
| Editor | Quill 2 (served from `node_modules`) | Mature rich-text editor; bold/italic/underline/headings/lists out of the box |
| Frontend | Vanilla JS SPA (no bundler) | No build step to break; reviewers run `npm start` |
| Upload | `multer` (memory) + `mammoth` (.docx) + `marked` (.md) | Turn files into new editable docs |
| Sanitizing | `sanitize-html` | Stored HTML is rendered, so it must be cleaned server-side |
| Auth | Seeded users, scrypt password hashes, opaque session token cookie | Real enough to demo sharing; trivial to reason about |
| Tests | `node:test` + `supertest` (API), Playwright (E2E) | One meaningful test layer each side |
| Deploy | Dockerfile + `render.yaml` (Render free tier) | Free, works with SQLite (re-seeded on boot) |

## Data model

- `users(id, email UNIQUE, name, password_hash)`
- `sessions(token PK, user_id, created_at)`
- `documents(id, owner_id, title, content_html, created_at, updated_at)`
- `document_shares(document_id, user_id, role['viewer'|'editor'], PK(document_id,user_id))`

Content is stored as sanitized HTML (Quill output) — preserves formatting, easy to reopen.

## API

| Method | Path | Notes |
|---|---|---|
| POST | /api/auth/login | email + password → session cookie |
| POST | /api/auth/logout | |
| GET | /api/auth/me | |
| GET | /api/users | list other users (for share picker) |
| GET | /api/documents | `{ owned: [...], shared: [...] }` |
| POST | /api/documents | create (title optional) |
| GET | /api/documents/:id | needs owner/share access; returns `role` |
| PATCH | /api/documents/:id | title and/or content; owner or editor |
| DELETE | /api/documents/:id | owner only |
| POST | /api/documents/import | multipart `file` (.txt/.md/.docx, ≤ 2 MB) → new doc |
| GET | /api/documents/:id/shares | owner only |
| POST | /api/documents/:id/shares | `{ email, role }` owner only |
| DELETE | /api/documents/:id/shares/:userId | owner only |

Access rules: owner = full; editor = read + edit content/title; viewer = read only (editor
rendered read-only in UI and PATCH returns 403). No access = 404 (don't leak existence).

## UI

1. Login page with seeded accounts listed (click to fill).
2. Dashboard: "New document", "Import file" (.txt/.md/.docx stated in UI), two sections
   **My documents** and **Shared with me** (shows owner + role badge).
3. Editor: inline-editable title, Quill toolbar (H1/H2/H3, bold, italic, underline,
   bullet/numbered lists, clear), autosave (debounced) + explicit Save, save-status
   indicator, Share dialog (owner only), read-only banner for viewers.

## Deliberate scope cuts

- No real-time co-editing (last-write-wins; noted in architecture doc).
- No signup / password reset — seeded accounts only.
- No version history, comments, or images.
- Single SQLite file; demo deployment re-seeds on cold start.

## Build order

1. Plan + testing requirements (this file, `TESTING.md`)
2. DB + seed + auth
3. Documents CRUD + access control
4. Sharing endpoints
5. Upload/import
6. Frontend (login, dashboard, editor, share dialog)
7. API tests, Playwright E2E
8. README, ARCHITECTURE, AI_WORKFLOW, SUBMISSION, deploy config
