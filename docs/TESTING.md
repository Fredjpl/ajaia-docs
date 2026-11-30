# Testing Requirements

Each requirement maps to an assignment task and to the automated test that covers it.
`npm test` runs API tests; `npm run test:e2e` runs Playwright against a fresh DB.

## Functional requirements

| ID | Requirement | Covered by |
|---|---|---|
| R1 | User can log in with a seeded account; bad credentials rejected (401) | api: auth · e2e: login |
| R2 | Unauthenticated API requests get 401 | api: auth |
| R3 | Create a new document (default title "Untitled document") | api: documents · e2e: create/edit |
| R4 | Rename a document | api: documents · e2e: create/edit |
| R5 | Edit content with bold, italic, underline, headings, bullet + numbered lists | e2e: create/edit |
| R6 | Save, refresh, reopen → title + formatting preserved | api: documents · e2e: create/edit |
| R7 | Import `.txt`, `.md`, `.docx` → new editable document | api: import · e2e: import |
| R8 | Unsupported file type / empty / >2 MB rejected with clear message (400/413) | api: import |
| R9 | Owner shares doc with another user by email (viewer or editor) | api: sharing · e2e: sharing |
| R10 | Dashboard separates "My documents" and "Shared with me" | api: sharing · e2e: sharing |
| R11 | Viewer can read but not edit (403 on PATCH, read-only editor in UI) | api: sharing · e2e: sharing |
| R12 | Editor can edit shared doc; cannot share or delete it | api: sharing |
| R13 | User without access gets 404 for the doc | api: sharing |
| R14 | Owner can revoke access | api: sharing |
| R15 | Stored HTML is sanitized (`<script>`/`onerror` stripped) | api: documents |
| R16 | Validation: title length ≤ 200, non-string content rejected, invalid share role/email rejected | api: documents, sharing |
| R17 | Dashboard tabs (All / Owned / Shared) and search (title + body) filter correctly | e2e: dashboard |
| S1 | *Stretch:* each save records a version with author; same-author bursts fold into one; another editor starts a new one | api: versions |
| S2 | *Stretch:* restore brings back old title + content, is itself recorded, and survives reload | api: versions · e2e: history |
| S3 | *Stretch:* viewers can browse but not restore history; outsiders get 404; version ids are scoped to their document | api: versions |
| S4 | *Stretch:* every op is broadcast in order to all clients (sender gets it as its ack); presence and cursors are broadcast; outsiders cannot subscribe | api: collab · e2e: live |
| S5 | *Stretch:* a keystroke reaches another user's screen in < 1 s (measured ~20–100 ms); remote caret shows with name | e2e: live |
| S6 | *Stretch:* two users typing at the same time converge to identical text with nothing lost; formatting and titles sync; ops are sanitised; stale whole-doc PATCH still 409s | api: collab · e2e: live |
| S7 | *Stretch:* Markdown export converts headings, emphasis, both list types; correct filename; respects access | api: collab · e2e: export |

## Non-functional checks (manual)

- Data persists across server restart (SQLite file in `data/`).
- Usable at laptop width; editor toolbar visible; save status visible.
- Errors surface as toasts, not silent failures.

## How to run

```bash
npm install
npx playwright install chromium   # first time only
npm test          # API tests (node:test + supertest), in-memory DB
npm run test:e2e  # Playwright E2E, starts the server on port 3100 with a temp DB
```
