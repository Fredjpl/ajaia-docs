# Submission — Ajaia Docs

## Links

- **Live product URL:** https://ajaia-docs-h9fc.onrender.com (Render free tier; may take 30–60 s to wake after idling)
- **Source code:** https://github.com/Fredjpl/ajaia-docs
- **Walkthrough video:** https://www.loom.com/share/6bb9b101533a46f68677dd7d38522a4e (also in [`VIDEO_URL.txt`](VIDEO_URL.txt))
- **Google Drive:** https://drive.google.com/file/d/16BcrcHMXtc_Kv3HGDJCk-nYV9ZtxoR96/view?usp=sharing

## Test accounts (password `password123` for all)

- `alice@ajaia.test` — owns the seeded welcome doc
- `bob@ajaia.test` — editor on Alice's welcome doc
- `carol@ajaia.test` — starts with no access; use to test sharing

## What's included

| Item | Location |
|---|---|
| Source code | `src/` (server), `public/` (UI), `tests/` |
| README with local setup & run instructions | [`README.md`](README.md) |
| Architecture note | [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) |
| AI workflow note | [`docs/AI_WORKFLOW.md`](docs/AI_WORKFLOW.md) |
| MVP plan | [`docs/PLAN.md`](docs/PLAN.md) |
| Testing requirements (req → test mapping) | [`docs/TESTING.md`](docs/TESTING.md) |
| Automated tests | `tests/api/` (32 API tests), `tests/e2e/` (9 Playwright tests) |
| Screenshots | [`docs/screenshots/`](docs/screenshots/) |
| Deployment config | `Dockerfile`, `render.yaml` |
| Walkthrough video URL | [`VIDEO_URL.txt`](VIDEO_URL.txt) |
| This file | `SUBMISSION.md` |

## Status

**Working:** create / rename / edit / delete documents; rich text (H1–H3, bold, italic,
underline, strike, bullet & numbered lists, quote, link); autosave + manual save; reload
preserves formatting; import `.txt` / `.md` / `.docx` as new documents; share by email as
viewer/editor, change role, revoke; "My documents" vs "Shared with me"; server-enforced
permissions; SQLite persistence; API + E2E tests; dashboard tabs, search and drag-and-drop
import.

**Stretch features:**
- Version history with attribution — automatic snapshots (who + when), preview, one-click
  restore (itself undoable); viewers can browse but not restore.
- Live co-editing with collaboration indicators — multiple people type in the same doc at
  once (operational transform over Server-Sent Events, ~20–100 ms keystroke latency),
  concurrent edits are merged, plus "viewing / editing" presence and named remote carets.
- Export to Markdown (.md download) and PDF (print stylesheet → Save as PDF).

**Incomplete / out of scope:** offline editing, sign-up/password reset, comments, images;
live sessions are held in one server process (fine for this scale, not horizontally scaled). Free-tier deployment resets data on restart.

**Next 2–4 hours:** persistent DB for the live demo, visual diffs between versions,
comments anchored to text. Details in `docs/ARCHITECTURE.md`.
