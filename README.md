# AI Video Editor

**A local-first video editor for macOS that learns the rhythm of a reel you love — and rebuilds it with your own footage.**

Import a short-form reel as a _reference_. The editor measures it — every cut, the length of each shot, its colour, its loudness, its tempo and how its cuts sit on the beat — and turns that into a **recipe**: an editable list of slots, counted in beats. Pick your own music and it generates a sequence in the reel's format with every slot marked on _your_ track's beat grid. Drop your clips in (or let it fill the slots from your favourites) and compare your cut side by side with the original, shot by shot.

All of that runs on your Mac, with no AI and no account. An optional Claude-powered assistant is planned on top — it will propose edits you approve, never touch your project directly.

> **Status: pre-alpha.** Phases 1–3.5 of the [roadmap](docs/ROADMAP.md) are built and tested: media management, a multitrack timeline with frame-accurate playback, and reference-driven editing. **Export isn't built yet** (Phase 5), and neither are colour grading, transitions, transcription or the AI assistant. It's a working editor you can cut in, not yet one you can finish a video with.

---

## Highlights

### Reference-driven editing (no AI needed)

- **Import a reel as a reference.** References are read-only by design: they can be watched, measured and compared, but the edit engine refuses to put one on a timeline — so someone else's footage can never end up in your export. There's no downloader; you save the reel and import the file.
- **Automatic analysis**
  - **Cuts:** adaptive scene-change detection, found exactly even between similar-looking shots.
  - **Pacing:** shot lengths, cuts per minute.
  - **Look:** each shot's brightness and colour.
  - **Sound:** silences and EBU R128 loudness.
  - **A contact sheet:** one frame per shot.
- **Our own beat tracker** (FFmpeg doesn't have one).
  - **How it works:** spectral-flux onsets → autocorrelation tempo → dynamic-programming beat tracking, in a worker thread.
  - **Measured:** within ±1 BPM and 25 ms on test material.
  - **Honest:** says _"no steady beat"_ rather than inventing a tempo.
- **Recipes and templates.**
  - **From the reference:** one slot per shot, in half beats when the tempo is known.
  - **Editable:** add notes like _"wide shot, on the drop"_, reorder, add or remove slots.
  - **Reusable:** save a recipe as a template for every project.
- **Generate a sequence:** the reel's shape (e.g. 9:16), your music starting on its first beat, slots marked on the beat grid. One undo removes the lot.
- **Fill the slots:** drag a clip into a slot to fill exactly that range, or fill every empty slot from your selection or favourites.
- **Compare:** the reference plays next to your cut, slot _n_ against shot _n_, time-stretched so both cut together.

### A real editor underneath

- **Media library**
  - **Import:** files or whole folders, with duplicate detection by content.
  - **Metadata:** read from the files themselves (rotation, variable frame rate, bit depth, HDR, recording date).
  - **Browsing:** hover-scrub filmstrips, waveforms, search, favourites, tags and collections.
  - **Proxies:** made with VideoToolbox.
  - **Missing files:** detection and relinking.
- **Multitrack timeline**
  - **Edits:** insert, overwrite, move, trim (with ripple), split, delete and ripple delete, all with live previews computed by the same code that applies the edit.
  - **Tracks:** lock, hide, mute; linked picture and sound.
  - **Navigation:** snapping, markers with notes, keyboard-first editing (blade, nudge, in/out marks, insert/overwrite).
  - **Sequences:** several per project, including 9:16.
- **Frame-accurate playback**, picture and sound kept in sync across cuts. The approach was chosen by measuring the options first ([ADR-0005](docs/decisions/0005-preview-pipeline.md)).
- **Every change is a command**
  - **Undo/redo:** exact, and they survive closing the app.
  - **Autosave:** every edit is committed as you make it.
  - **Crash safety:** a test kills the app mid-edit, then checks nothing confirmed was lost.

## Principles

- **Your footage stays put.** Originals are only ever read — never modified, moved, copied or uploaded. Editing is non-destructive.
- **You're the director.** The planned AI assistant will _propose_ edits in the same validated command format the app uses; nothing changes until you approve, and every change is undoable.
- **Local first.** No accounts, no telemetry, no cloud backend. The only network calls will be to the Claude API, only when you use an AI feature, showing what is sent.
- **Measure, don't guess.** Timing, colour and tempo are measured exactly by code; AI is reserved for judgement.

## How it's built

|          |                                                                                                                                    |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| App      | Electron, React 19, TypeScript (maximum strictness: no `any`, no casts, zod at every trust boundary)                               |
| Media    | FFmpeg / FFprobe as child processes, VideoToolbox hardware encoding, a custom `ave-media://` protocol that serves media by id only |
| Data     | SQLite via Node's built-in `node:sqlite`, one database per project, forward-only migrations                                        |
| Time     | Integer frames and rational frame rates throughout — never floating-point seconds on the timeline                                  |
| Playback | `<video>` elements per track, pre-rolled before each cut, kept in sync with a calibrated master clock                              |
| Tests    | Vitest (unit + integration against real FFmpeg) and Playwright driving the real Electron app; all test media is generated          |

The main process owns the project; the renderer is a sandboxed, read-only mirror that sends validated commands over a typed IPC bridge. Editing logic is pure shared code, so drag previews, undo and (later) AI proposals all run the same functions. See [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

## Getting started

**Requirements:** macOS 13+ on Apple Silicon, Node.js 24+, and FFmpeg (`brew install ffmpeg`).

```bash
git clone https://github.com/johnBaloran/ai-video-editor.git
cd ai-video-editor
npm ci
npm run dev
```

The Electron binary downloads the first time the app or the end-to-end tests run. The app finds FFmpeg on your `PATH` or in Homebrew's folders, or you can point it at a folder.

### Try the reference workflow

1. **New Project…**, then import some footage and a piece of music (⌘I).
2. **Import Reference…** (⌥⌘I) and pick a reel you've saved. It's measured automatically.
3. In the Inspector, choose **Make recipe**. Adjust slots and notes if you like, then **Save**.
4. Pick your music and **Generate sequence**.
5. Select clips in the media browser and press **Fill slots** — or drag clips into slots yourself.
6. Open the **Compare** tab and press play.

Press **?** in the timeline toolbar for every keyboard shortcut.

## Development

```bash
npm run dev         # the app with hot reload
npm run check       # typecheck + lint (zero warnings) + format check + unit/integration tests
npm run test:e2e    # build, then drive the real Electron app with Playwright
```

- Tests need FFmpeg installed. They generate their own media (test patterns, tones, click tracks); real footage is never committed.
- Projects are plain folders containing `project.sqlite` plus `cache/`, `backups/` and `exports/`.

New here? Read [`CLAUDE.md`](CLAUDE.md) (the working rules for the codebase), then the [roadmap](docs/ROADMAP.md) and the [architecture](docs/ARCHITECTURE.md). Decisions and the measurements behind them are recorded as [ADRs](docs/decisions/).

## Roadmap

| Phase |                                                                                                                            | Status  |
| ----- | -------------------------------------------------------------------------------------------------------------------------- | ------- |
| 1     | Foundation: projects, secure Electron shell, typed IPC, undo/redo                                                          | ✅ Done |
| 2     | Media management: import, metadata, proxies, browser, viewer                                                               | ✅ Done |
| 3     | Timeline: model, editing, playback with A/V sync, keyboard editing                                                         | ✅ Done |
| 3.5   | Reference rhythm template: analysis, beats, recipes, generate, fill, compare                                               | ✅ Done |
| 4     | Audio and colour: clip transforms (fill/crop for 9:16), LUT grading with preview/export parity, look matching, transitions | Next    |
| 5     | Rendering and export, app-rendered text and captions                                                                       | Planned |
| 6     | Footage analysis: transcription, scene detection, search                                                                   | Planned |
| 7     | AI editing assistant: proposals you approve, prompting a reel                                                              | Planned |

Details, known issues and per-phase reports are in [`docs/ROADMAP.md`](docs/ROADMAP.md).

## Documentation

- [Product spec](MASTER_PROMPT.md)
- [Architecture](docs/ARCHITECTURE.md)
- [Data model](docs/DATA_MODEL.md)
- [Roadmap, status and known issues](docs/ROADMAP.md)
- [Architecture decisions](docs/decisions/)
- [TypeScript rules](docs/TYPESCRIPT.md)
- [Licensing](docs/LICENSING.md)
- [Contributing](CONTRIBUTING.md)

## Licence

[GPL-3.0](LICENSE). FFmpeg is not bundled; see [`docs/LICENSING.md`](docs/LICENSING.md) for how it and every dependency fit the licence.
