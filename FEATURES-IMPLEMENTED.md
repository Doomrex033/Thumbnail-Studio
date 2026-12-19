# Thumbnail Studio — Implemented Features (Current Build)

This document lists features that are **implemented in the current codebase/build** (v0.4.0 baseline) and verified by code/tests in this workspace. It is a status snapshot, not a roadmap.

## 1) Desktop app foundation (offline-first)
- **Electron + React + TypeScript** desktop app (Windows-focused packaging via electron-builder/NSIS).
- **Local-first workflow**: video/media processing runs locally; media is not uploaded to cloud services.
- **Bundled/local binaries** used by the app for media/AI tasks (FFmpeg/FFprobe, whisper.cpp, local llama.cpp runtime assets as configured by the project).
- **Local app data** stored under `%LOCALAPPDATA%\Thumbnail Studio\` (settings, projects/logs/models as applicable).
- **No cloud dependency for core editing** (import/edit/subtitle/render/thumbnail/shorts flows work locally).

## 2) Media import & project handling
- **Open/import a video** and probe metadata (duration, resolution, FPS, codecs/audio presence, etc.).
- **Add extra media/layers** (audio/video/image media support in project model/UI).
- **Open/save project files** (`.tsproj` project workflow) with project read/save IPC handlers.
- **Recent/saved project support** (project persistence paths/utilities present).
- **Unsaved-changes close confirmation** (app close confirmation flow).

## 3) Preview, timeline & editing
- **Video preview player** with playback controls and timeline interaction.
- **Trim/keep-region editing** (remove regions / keep-segment based editing model).
- **Timeline marks** and clip-edge trim-handle editing.
- **Removed-parts management** (removed regions list/playback behavior in editor flow).
- **Extra timeline layers** (audio/video/image layers, including mute/volume controls where applicable).
- **Sequential media support** (videos/images sequencing on timeline).
- **Manual cut workflow** (mark/remove/cut regions and render final output).

## 4) Auto-trim / silence detection
- **Automatic silence detection** (`trim:detect`) using FFmpeg-based analysis.
- **Configurable trim behavior** (padding/threshold/min-silence settings exposed in app settings/UI flow).
- **Detected regions applied to edit timeline** for review before render.

## 5) Subtitles / captions / transcript
- **Subtitle generation** from video audio using local whisper.cpp (`subtitle:generate`).
- **Import subtitles** from `.srt` / `.vtt` files.
- **Export subtitles** to `.srt`.
- **Subtitle translation** flow (`subtitle:translate`) with source/target language handling.
- **Caption styling modes** (including `segments` / `chunked` styles).
- **Subtitle timing modes** (`source` / `output` timing support).
- **Burn subtitles into exported video** (render option).
- **Subtitle editor/state in UI** (caption track/cues used by preview, AI, and shorts flows).

## 6) Rendering / export
- **Local FFmpeg render pipeline** (`video:render`) with progress events and cancellation.
- **Cut/merge export** based on remove regions / keep segments.
- **Export options** (container/format, resolution, FPS, quality/encoder-related options, audio options).
- **Subtitle burn-in during export** (when enabled).
- **Output folder selection** and open/show exported file in system shell.
- **Render job queue/guard behavior** (heavy tasks handled through main-process job management).

## 7) Thumbnail workflow
- **Auto thumbnail candidate generation** (`thumbnail:candidates`) from video frames/scenes.
- **Single thumbnail generation** (`thumbnail:generate`).
- **Manual thumbnail selection** (`thumbnail:setManual`) from an image file.
- **Thumbnail composition/export** (`thumbnail:compose`) with overlay/text/settings.
- **Thumbnail phrase suggestion support** (`thumbnail:phrases`) using AI/provider path when available.
- **Preview/selection UI** for thumbnail candidates and overlay editing.

## 8) Auto-Shorts (vertical shorts)
- **Shorts analysis** from video + subtitles/cues (`shorts:analyze`).
- **Candidate generation/scoring** with editable short candidates (bounds/crop/status).
- **Face-aware crop planning** (`shorts:planCrop`) and crop preview (`shorts:cropPreview`).
- **Short render/export** (`shorts:render`) with progress/cancel support.
- **9:16 Shorts preview mode in the player** (vertical preview while a short is actively previewed/played).
- **Preview-mode correctness fixes implemented**:
  - Short preview stays **9:16 only during Short playback**.
  - Preview resets to normal/horizontal when short preview ends / user leaves short preview.
  - Late `loadedmetadata` does not override/reset an active short preview.

## 9) AI (optional, off by default)
### General AI behavior
- **AI is off by default** (`aiEnabled` default false).
- **AI panel UI** for configuring provider, running packaging/shorts/thumbnail AI workflows.
- **Transcript-digest-based prompting** for metadata generation (no raw media upload requirement for AI metadata flows).
- **Assistant result generation** (titles, hook, description, tags, hashtags, chapters/packaging metadata).

### Provider support (implemented)
- **Local model (offline, GGUF)** via bundled local llama.cpp runtime.
- **Google AI provider** (Gemini, free-tier API key from Google AI Studio) for cloud generation.
- **Custom OpenAI-compatible provider** (user-supplied name/base behavior, chat endpoint, model, auth header style, API key).

### Local GGUF model support (universal)
- **Import any `.gguf` model file** (or a folder containing a GGUF / manifest + model) for local offline use.
- **Generic GGUF validation on import** (GGUF magic/size/checksum handling as implemented).
- **Local model storage** under `%LOCALAPPDATA%\Thumbnail Studio\models\<id>\...`
- **Model management UI**: list/import/remove/select local models.
- **Runtime compatibility handling improved** for generic models:
  - resolves installed model path robustly (actual model file path, legacy folder fallback)
  - retries chat request without `response_format` / `chat_template_kwargs` when a model/server rejects them
- **Qwen3 is recommended/tested default**, but the app is **not hard-restricted to Qwen-only models**.

### API key handling / privacy
- **Saved API keys are write-only/hidden** from renderer-facing settings.
- **Keys stored securely via Electron `safeStorage`** (Windows DPAPI-backed on Windows).
- Renderer/settings UI sees only **`hasGoogleApiKey` / `hasCustomApiKey`** flags (not plaintext keys).
- **No plaintext key persistence in normal app settings** for saved keys.

## 10) In-app updates (implemented)
- **Manual update check** from UI and **silent packaged startup check** (implemented).
- **GitHub latest-release update check** (`releases/latest` + `latest.yml` metadata path).
- **Version comparison** to detect newer version.
- **Download update installer** to local updates folder (`userData/updates`) with progress reporting.
- **SHA-512/size verification** before install.
- **Install on quit / launch installer** flow (NSIS silent install path for updater).
- **Existing offline/bundled update fallback path retained** (`checkForUpdates()` / bundled metadata fallback).
- **Updater IPC/API wiring** in main/preload/renderer (check/download/install/progress).

## 11) Installer / packaging behavior
- **Windows NSIS installer build** configured (`npm run dist`).
- **Model-free installer** (local GGUF models are imported separately by user).
- **Duplicate interactive install guard** (`build/installer.nsh`):
  - if app is already installed and setup is run interactively, shows an **“already installed”** message and exits
  - silent install path is not blocked (used for updater installs)

## 12) Help / diagnostics / reporting
- **Contact/report issue flow** with attachment picking/info/send IPC handlers.
- **Logs and local diagnostics** stored locally (logs path/utilities present).
- **Open external links / reveal files/folders** via shell integrations.

## 13) Settings & customization (implemented)
- **Persistent app settings** (theme/accent/UI/editor/render/AI/subtitle/shorts-related settings).
- **Provider settings** (local/google/custom) including custom endpoint/model/auth-header selection.
- **Shorts settings** (aspect/profile/duration/count/caption/subtitle options).
- **Caption/subtitle appearance and behavior settings**.
- **Output/render defaults** (format/quality/FPS/resolution/audio defaults).

## 14) Automated/manual test scripts available (repo)
The repo includes scripts/tests for major subsystems (examples):
- `typecheck`, `build`
- core/timeline/render-quality/player/subtitle/translation/thumbnail/shorts/face/scoring
- model-pack/assistant/google/custom/llm-runtime/ai-panel
- update test (`test:update`)
- UI/e2e/packaged smoke tests

## Notes / constraints (important)
- **Local GGUF compatibility depends on the bundled llama.cpp runtime and the model itself** (architecture/template/RAM/VRAM/CPU fit). Importing is generic, but not every GGUF model is guaranteed to run well on every machine.
- **Qwen3 GGUF** remains the recommended/tested local-model default.
- **Google/custom providers require user-provided credentials/endpoints** and internet access; local GGUF mode is the offline path.
- This document describes implemented features, not release/publishing status (GitHub release asset updates/push state are separate operational steps).
