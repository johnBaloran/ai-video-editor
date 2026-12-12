# AI Video Editor

**A free, open-source video editor for macOS — built to be edited by prompt.**

Describe the edit you want — _"cut this like the reel I imported, on the beat of this song, using my sunset clips"_ — to Claude Code or your favourite LLM, and the editor applies it as real, undoable edits on a real timeline. Not a black box that renders a video for you: a proper multitrack editor where the AI works the same controls you do, and you can see, tweak or undo every change.

It's local-first: your footage never leaves your Mac, there's no account and no subscription, and you bring your own model.

> **Status: pre-alpha, built in the open.** Everything below works today — editing, grading, sound, text and export. **Prompting from an LLM is planned, not built yet** — the edit engine was designed for it from day one (see [How prompting works](#how-prompting-works)).

---

## Why prompt a video editor?

Editing short-form video is mostly repetitive judgement: matching a pace, landing cuts on the beat, picking the shot that fits. LLMs are good at the judgement but can't watch video or drive a GUI reliably. So this editor splits the work:

- **The app measures** everything that can be measured exactly — cut points, shot lengths, tempo and beats, colour, loudness — locally, with no AI.
- **The LLM decides** — which clip goes where, what to tighten, what to try — by sending small, validated edit commands.
- **You approve and refine.** Every AI change is an ordinary edit: visible on the timeline, undoable with ⌘Z.

## What works today

### Rebuild a reel's rhythm with your footage

- **Import a reel you like as a reference.** It's read-only: it can be watched, measured and compared, but the editor refuses to put it on a timeline, so someone else's footage can't end up in your video.
- **It's measured automatically:**
  - **Cuts:** found exactly, even between similar-looking shots.
  - **Pacing:** shot lengths and cuts per minute.
  - **Look:** each shot's brightness and colour.
  - **Sound:** loudness and silences.
  - **Beat:** tempo, and how many cuts land on it.
  - **A contact sheet:** one frame per shot.
- **Get a recipe:** the reel's structure as editable slots, counted in beats, which you can save as a template for any project.
- **Generate a sequence** for your music: the reel's shape (e.g. 9:16), the music starting on its first beat, every slot marked on the beat grid.
- **Match it closely or loosely:** keep the reel's exact slot pattern, or keep its feel and let it repeat on the bar lines of your song.
- **Get a shot list** for a shoot: how many shots, how long each is at your song's tempo, and whether to hold the camera steady or move it, measured from how much each reference shot moves. Copy it as text.
- **Match the look:** a starting grade that brings a clip's colour to the reel's — or to one of its shots — measured and fitted with no AI, then yours to fine-tune.
- **Fill the slots** by dropping clips in, automatically by content (each slot's note and camera hint matched against your analysed shots), or from your favourites, then **compare** your cut with the reel side by side, shot by shot. Landscape clips fill a vertical frame automatically.

### Export, text and captions

- **Export** to MP4 or MOV with presets for YouTube (4K and 1080p), Shorts, Reels and TikTok, or your own size, codec and bitrate. Hardware encoding (VideoToolbox) with a software fallback, progress and cancel, and a warning before it would upscale.
- **What you see is what you export.** The export is one FFmpeg render built from the same maths as the preview — framing, grades, transitions, speed, effects and the sound mix — and tests compare exported frames with the live preview.
- **Fast re-exports:** the picture renders in cached chunks, so after a small change only the affected seconds are rendered again.
- **Text and captions:** titles in six styles (or your own saved ones), fade / slide / pop / typewriter animation, `.srt` caption import, and corner-pinned text that follows a surface between keyframes. Text is drawn by the app, so it looks identical in the preview and the file.

### Find the good bits in your footage

- **Shot analysis, on your Mac:** every clip split into shots, each with a key frame and plain tags — _Pans right_, _Steady_, _Shaky_, _Dark_, _Soft_ — in about 3 seconds for 20 seconds of 4K.
- **Hidden cut points:** where a hand covers the lens, where the camera moves fastest, and (with person masks) the top of a jump — click to jump there.
- **Cut flow:** see whether the cut into the next clip carries the eye (both moving the same way) or jars.
- **Search what's in your footage:** "steady shots that pan right", "lens covered", a spoken phrase, or — with optional Claude shot descriptions — "coffee pour at sunset". Results are moments, not just files.
- **Describe shots with Claude (optional):** one small still per shot, shown to you before anything is sent; descriptions are editable and searchable offline afterwards.

### Transcripts and talking-head edits

- **Transcribe on your Mac** with whisper.cpp — your audio never leaves the machine. Every word is timed: click a word to jump there, search what was said, export text or `.srt` subtitles, and correct misheard words.
- **Tighten speech:** remove long pauses and "um"s from a clip in one undoable edit, keeping a breath either side.

### People: text behind them, silhouettes

- **Find the person** in a clip and the app cuts them out of every frame, on your Mac's GPU — no upload, no account. The model (MediaPipe, Apache-2.0) ships with the app.
- **Text behind a person:** keep them in front of titles and overlays, as in so many reels.
- **Silhouettes:** fill the person solid white or see-through grey.
- **Clean edges:** soften, shrink or expand the cut-out, and hide or hold the mask on any frame it gets wrong.
- **Same in the export:** the export applies the edges with the same code as the preview, and a test compares the two.
- **Body pose** is tracked too, and finds moments like the top of a jump — the cut points the assistant will suggest.

### A real editor underneath

- **Media library**
  - **Import:** video, audio and still images (photos, logos, transparent PNGs), from files or folders, with duplicate detection.
  - **Metadata:** read from the files themselves (rotation, frame rate, HDR, recording date).
  - **Browsing:** hover-scrub previews, waveforms, search, favourites, tags and collections.
  - **Proxies and missing files:** hardware-encoded proxies (HLG footage converted to Rec.709 on the way, so it doesn't look washed out), and relinking for missing files.
- **Multitrack timeline**
  - **Edits:** insert, overwrite, move, trim and ripple, roll and slip (with a two-up view of the frames that meet), split and ripple delete, with live previews.
  - **Tracks:** linked picture and sound; lock, hide and mute.
  - **Navigation:** snapping, markers with notes, keyboard-first editing.
  - **Sequences:** several per project, any aspect ratio including 9:16.
  - **Layers:** every video track is composited, top over bottom, with opacity — so stills, logos and overlays sit over your footage.
  - **Transitions:** cross-dissolve, dip to black or white, and reel-style flash, zoom blur and block reveal, with a matching audio crossfade on linked sound.
  - **Speed:** constant speeds (the same footage in a new length) and eased speed ramps — ramp up, ramp down, fast–slow–fast — with sound kept in sync.
  - **Reel effects:** zoom punch, shake, flash and blur-in, dropped at the playhead.
  - **Sound:** level, fades, level keyframes, 3-band EQ, background-noise reduction, ducking music under voices, and a master meter that warns when the mix clips.
  - **Reframing:** fit or fill the frame, scale, and drag the picture in the viewer to reposition it.
- **Colour grading** per clip: exposure, contrast, highlights and shadows, white balance, saturation and vibrance, plus tone curves, eight-band HSL and lift/gamma/gain colour wheels, and imported `.cube` LUTs at any strength, previewed live on the GPU. Start from seven gentle looks (natural, warm or moody cinematic, cool night, golden hour, muted, high contrast) and save your own as presets for every project. The grade compiles to a 3D LUT that's also written as a `.cube` file for FFmpeg, so the export will match the preview; a test checks FFmpeg's result against our own.
- **Frame-accurate playback**, with picture and sound kept in sync across cuts.
- **Safe by design**
  - **Your originals:** never modified.
  - **Every edit:** undoable, with undo/redo that survives restarts.
  - **Autosave and crash recovery:** every edit is saved as you go, and a test kills the app mid-edit to prove nothing confirmed is lost.
- **Our own beat tracker**, since FFmpeg doesn't have one. It says "no steady beat" rather than inventing a tempo.

## How prompting works

Every change to a project — trimming a clip, filling a slot, generating a sequence — is a **typed, validated command**, the same one the UI sends when you drag something:

```json
{
  "type": "timeline.place",
  "sequenceId": "…",
  "placements": [{ "mediaId": "…", "trackId": "…", "at": 120, "duration": 45, "sourceIn": 30 }]
}
```

The app checks each command against the project before applying it: media exists, clips don't overlap, references never reach a timeline. Then it stores the exact inverse for undo. That's what makes prompting safe: an LLM can't corrupt your project, run shell commands or touch your files. It can only propose edits the app understands, and you can undo any of them.

**Prompt with Claude Code:** a local bridge (an MCP server) lets **Claude Code — or any MCP-capable LLM client —** read your project (footage analysis, transcripts, references, recipes, music sections, your timeline notes and preferences) and propose edits. Proposals land in the app's Assistant panel, where you approve, reject or tweak each change, preview the result, and apply it as one undoable step. It's off by default, local only (a private socket plus a token), and the bridge can never apply anything itself. Turn it on in **Settings › Claude Code** and run the command it shows once.

## Getting started

**Requirements:** macOS 13+ on Apple Silicon, Node.js 24+, and FFmpeg (`brew install ffmpeg`).

**Optional, for transcription:** whisper.cpp's `whisper-cli`. On macOS 14+: `brew install whisper-cpp`. On macOS 13 (no Homebrew build), build it from source with Apple's compiler and put the one file where the app looks:

```bash
git clone --depth 1 --branch v1.9.6 https://github.com/ggml-org/whisper.cpp.git ~/whisper.cpp-src
cd ~/whisper.cpp-src && cmake -B build -DBUILD_SHARED_LIBS=OFF -DGGML_METAL_EMBED_LIBRARY=ON
cmake --build build -j 8 --config Release --target whisper-cli
mkdir -p ~/.local/bin && cp build/bin/whisper-cli ~/.local/bin/
```

Then download a speech model from **Settings › Transcription** (once; checked by SHA-256).

```bash
git clone https://github.com/johnBaloran/ai-video-editor.git
cd ai-video-editor
npm ci
npm run dev
```

### Try the reference workflow

1. **New Project…**, then import some footage and a piece of music (⌘I).
2. **Import Reference…** (⌥⌘I) and choose a reel you've saved. It's measured automatically.
3. In the Inspector, choose **Make recipe**. Adjust the slots if you like, then **Save**.
4. Pick your music and **Generate sequence**.
5. Select clips and press **Fill slots**, or drag clips into the slots yourself.
6. Open the **Compare** tab and press play.

Press **?** in the timeline toolbar for every keyboard shortcut.

## Built with

|        |                                                                                                                |
| ------ | -------------------------------------------------------------------------------------------------------------- |
| App    | Electron, React 19, TypeScript at maximum strictness (no `any`, no casts, zod validation at every boundary)    |
| Media  | FFmpeg / FFprobe as child processes, VideoToolbox hardware encoding                                            |
| Masks  | MediaPipe Pose Landmarker in a Web Worker on the GPU — person masks and body pose, bundled, nothing downloaded |
| Speech | whisper.cpp (Metal) as a child process; models downloaded once, on request, and checked by SHA-256             |
| Search | SQLite FTS5 over shot analysis, descriptions and transcripts                                                   |
| Data   | SQLite (Node's built-in `node:sqlite`), one database per project                                               |
| Time   | Integer frames and rational frame rates — never floating-point seconds on the timeline                         |
| Tests  | Vitest (unit + integration against real FFmpeg) and Playwright driving the real app — all test media generated |

The main process owns the project; the sandboxed UI sends validated commands over a typed bridge. Editing logic is pure shared code, so drag previews, undo and LLM proposals all run the same functions.

```bash
npm run check       # typecheck + lint (zero warnings) + format check + unit/integration tests
npm run test:e2e    # build, then drive the real Electron app with Playwright
```

## Roadmap

- [x] Editor foundation: projects, undo/redo, secure app shell
- [x] Media management: import, metadata, proxies, browser, viewer
- [x] Multitrack timeline with frame-accurate, in-sync playback
- [x] Reference-driven editing: analysis, beats, recipes, generate, fill, compare
- [x] Shot lists from a reference, recipe match strength, "used in" counts per clip
- [x] Picture and motion: reframing for 9:16, layers with opacity, stills, transitions, speed ramps, reel effects
- [x] Colour: grading with curves, HSL and wheels, looks and presets, `.cube` LUTs, look match from a reference, HLG → Rec.709
- [x] Sound: levels, fades, keyframes, EQ, noise reduction, ducking, meters
- [x] Roll and slip edits with a two-up trim view
- [x] Export: presets for YouTube, Shorts, Reels and TikTok, hardware encoding, a render cache, preview-matched output
- [x] Text and captions: styles, animation, `.srt` import, corner-pin
- [x] Person masks: text behind people, silhouette effects, body pose
- [x] Footage analysis, search, hidden cut points, optional Claude shot descriptions, content-aware slot filling
- [x] Local transcription, transcript search and corrections, subtitle export, tighten-speech rough cuts
- [x] **Prompt editing via MCP: Claude Code or any LLM drives the editor**, with every change approved in the app

## Licence

[GPL-3.0](LICENSE). FFmpeg isn't bundled; install it yourself (see above).
