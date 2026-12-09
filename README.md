# AI Video Editor (working title)

A local-first desktop video editor for macOS (Apple Silicon), built for cinematic lifestyle and travel vlogs, with an optional Claude-powered editing assistant that proposes edits you approve.

> **Status:** pre-alpha — Phase 0 (planning). Nothing runs yet. See [`docs/ROADMAP.md`](docs/ROADMAP.md).

## Principles

- **Your footage stays put.** Original media is never modified, moved or uploaded. Editing is non-destructive.
- **You're the director.** The AI suggests; nothing changes until you approve, and every change is undoable.
- **Local first.** No accounts, no telemetry, no cloud backend. Transcription runs on your Mac. The Claude API is used only when you invoke an AI feature, and the app shows what is sent.

## Requirements (development)

- macOS 13+ on Apple Silicon
- Node.js 22+ (developed on 24)
- FFmpeg + FFprobe: `brew install ffmpeg`
- Optional: Anthropic API key for AI features (entered in the app, stored in Keychain)

## Development

_Commands are added in Phase 1._

```bash
npm install
npm run dev
```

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
