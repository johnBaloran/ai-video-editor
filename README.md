# AI Video Editor (working title)

A local-first desktop video editor for macOS (Apple Silicon), built for cinematic lifestyle and travel vlogs, with an optional Claude-powered editing assistant that proposes edits you approve.

> **Status:** pre-alpha — Phase 1 (foundation) complete: create, open, rename (with undo/redo), Save As and reopen projects in a five-panel editor shell. No media import or editing yet. See [`docs/ROADMAP.md`](docs/ROADMAP.md).

## Principles

- **Your footage stays put.** Original media is never modified, moved or uploaded. Editing is non-destructive.
- **You're the director.** The AI suggests; nothing changes until you approve, and every change is undoable.
- **Local first.** No accounts, no telemetry, no cloud backend. Transcription runs on your Mac. The Claude API is used only when you invoke an AI feature, and the app shows what is sent.

## Requirements (development)

- macOS 13+ on Apple Silicon
- Node.js 24+ (pinned for Volta in `package.json`; the tests use its built-in `node:sqlite`)
- FFmpeg + FFprobe: `brew install ffmpeg`
- Optional: Anthropic API key for AI features (entered in the app, stored in Keychain)

## Development

```bash
npm ci              # install exact dependency versions
npm run dev         # run the app with hot reload
npm run check       # typecheck + lint (0 warnings) + format check + unit/integration tests
npm run test:e2e    # build, then drive the real Electron app with Playwright
```

The Electron binary is downloaded automatically the first time the app or e2e tests run.

Projects are plain folders containing `project.sqlite` plus `cache/`, `backups/`, `exports/` and `transcripts/`. Original footage is only ever referenced, never copied or modified.

## Documentation

- [Product spec](MASTER_PROMPT.md)
- [Architecture](docs/ARCHITECTURE.md)
- [Data model](docs/DATA_MODEL.md)
- [Roadmap & status](docs/ROADMAP.md)
- [Architecture decisions](docs/decisions/)
- [Licensing](docs/LICENSING.md)
- [Contributing](CONTRIBUTING.md)

## Licence

[GPL-3.0](LICENSE). Third-party licensing notes (including FFmpeg): [`docs/LICENSING.md`](docs/LICENSING.md).
