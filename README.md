# Thumbnail Studio

A local Windows desktop studio that takes a raw video and, with minimal input:

- **Updates in place** — the app detects new releases and installs a verified update without uninstalling or reinstalling; projects and settings stay put
- **Previews the cut instantly** — an auto-playing player that skips every removed section, with an editable editor-style trim track
- **Drag-to-trim clip edges** — grab the teal handles at either end of the video clip to trim its start or end
- **Multiple timeline layers** — add audio, video or image files; audio is mixed into the export, and videos and images play full-screen (and can continue after the main video)
- **Trims automatically or manually** — keep the auto-detected cuts, adjust them, or drop two red marks to remove your own range
- **Restores removed parts with one click** — every cut is listed under Removed parts, and can be added back into the timeline
- **Previews cut footage without restoring it** — play any removed or auto-detected section in place to check what the cut is dropping
- **Offline automatic subtitles** - transcribe the video's audio with the bundled Whisper model, or import an SRT/VTT file that auto-syncs to every cut
- **Offline caption translation** - machine-translate the caption text into another language with the bundled local model; only the burned-in text changes and the video audio is never translated or replaced. Importing captions starts the preview so they play immediately
- **Custom thumbnail** - pick your own image for the thumbnail, or let the app auto-select one
- **AI thumbnails** — a face-aware 6-up candidate grid, short overlay phrases from the local model, and a composed 1280x720 JPEG with a safe-zone scrim
- **One-click AI Panel** — with AI switched on, a free Gemini key, another provider’s API key, or a local Qwen3 pack writes the title, description and tags while the panel renders a vertical short and a finished 1280x720 thumbnail in one run. Saved keys are hidden.
- **Auto-Shorts** — scores self-contained moments, plans a static face-aware 9:16 crop and renders a sequential queue with burned-in captions; previewing a short temporarily turns the monitor vertical
- **Offline AI Assistant** — titles, hook, description, tags, hashtags and chapter titles from a local Qwen3 GGUF pack, with no cloud calls
- **Watches the finished cut while rendering** — the edited preview (cuts, layers and captions) plays back during the export
- **Auto-selects a thumbnail** from the video using local image scoring (no AI keys, no cloud calls)
- **Auto-trims dead air and repeated/static footage**, with one-click review before export
- **Renders locally** at 360p / 480p / 720p / 1080p / 1440p / 4K, with quality, fps and audio presets

By default everything runs offline and AI is off. Originals are never modified. When you explicitly turn AI on and choose a cloud provider, only the transcript digest is sent to write packaging; video, audio and images stay on your PC.

## Download

Installers are published on the [Releases page](https://github.com/Doomrex033/Thumbnail-Studio/releases/latest). Download the setup `.exe`, run it, and optionally verify it against the `SHA256SUMS.txt` in the same release. The installer is model-free. AI is off until you switch it on in the AI Panel: choose Google AI (free-tier key from Google AI Studio), another OpenAI-compatible provider (your own endpoint, model and key), or a local GGUF model for fully offline packaging (Qwen3 recommended). Shorts and thumbnails work with AI off.

## Projects, File menu and Help menu

The app has its own in-window **File** and **Help** menus, styled like a video editor.

**File**

- **New Project** (`Ctrl+N`) clears the workspace for a fresh edit.
- **Open Project…** (`Ctrl+O`) opens a saved `.tstudio` project file.
- **Save Project** (`Ctrl+S`) writes the current edit to its project file, or asks where to save it the first time.
- **Save Project As…** (`Ctrl+Shift+S`) always asks for a new file.
- **Open Video…** (`Ctrl+Shift+O`) starts a new edit from a video.
- **Close Editor** (`Ctrl+W`) closes the app.

A project file is UTF-8 JSON and stores the video path, render settings, detected and manual cuts, excluded sections, clip edges, marks, layers and clips, every caption track, the selected caption language, the thumbnail, the AI assistant output, the Auto-Shorts settings/candidates and the thumbnail candidate grid/overlay. Opening a project restores the session without re-running auto-detect. Translations are recalculated on demand and are not stored.

The header shows the current project and an **Unsaved** / **Saved** badge. Closing the window, starting a new project, opening another project or opening another video while there are unsaved changes shows a **Save changes before closing?** dialog with **Save project**, **Don't save** and **Cancel**. Saving from that dialog writes all of the work above into the project file before the action continues.

**Help**

- **Check for Updates** checks the official GitHub release inside the app. If a newer build exists, click **Download update**; the installer is verified against the published checksum and runs silently so the app updates in place (no uninstall or reinstall). Projects, captions, settings and saved API keys are kept. Packaged builds also check quietly on startup and mark **Help** with a dot when an update is available. With no network, the check falls back to `assets/app/latest.json`.
- **About Us** (`F1`) shows the version, feature summary and developer details.
- **Contact Us** opens a report dialog. Write what went wrong and optionally attach a screenshot or a short screen recording (photos and videos up to 50 MB) — the file is copied into a local report folder and embedded in a ready-to-send email draft addressed to the developer (`het54595@gmail.com`) together with app/OS and project diagnostics. The report text can also be copied to the clipboard.

## Stack

- Electron + React + TypeScript (Vite)
- `ffmpeg-static` / `ffprobe-static` for all video work
- Bundled [whisper.cpp](https://github.com/ggml-org/whisper.cpp) with the `ggml-small.en` model for accurate offline speech recognition (no model download)
- Bundled [M2M100 418M](https://huggingface.co/facebook/m2m100_418M) (MIT) via `@huggingface/transformers` and ONNX Runtime for offline caption translation (no API keys, no network calls)
- `@napi-rs/canvas` for the fallback thumbnail
- `electron-store` for local settings

## Requirements

- Windows 10/11 (x64)
- Node.js 20+ only for development

## Development

```powershell
npm install
npm run dev
```

## Production build

```powershell
npm run build
npm run dist
```

`npm run dist` writes the NSIS installer to `release/`.

> **Windows note:** this project builds with `--config.win.signAndEditExecutable=false` because extracting electron-builder's `winCodeSign` cache requires symlink privileges. That skips exe signing/icon editing. If you run the terminal as Administrator or enable Windows Developer Mode, you can remove that flag to get a signed/icon-edited executable.

## Tests

```powershell
npm run make:demo              # generates test-assets/editable-demo.mp4 + layer media
npm run make:feature-demo      # generates the narrated feature-test package in test-assets/features
npm run verify:demo            # checks the demo's silence/static/duplicate test moments
node scripts/smoke-test.cjs     # generates a sample clip and checks raw ffmpeg commands
npm run test:core              # probe -> thumbnail -> trim detection -> audio + full-screen image + second-video render
npm run test:duplicate         # verifies pasted duplicate clips are detected
npm run test:no-audio          # video without an audio track + an added audio layer
npm run test:timeline          # keep/remove segment math plus layer-to-output and extension mapping
npm run test:subtitles         # SRT/VTT parsing, cut-aware cue mapping and ASS/SRT output
npm run test:scoring           # auto-shorts sentence scoring, keep windows and overlap suppression
npm run test:short             # vertical 1080x1920 render: crop, captions, progress, cancel
npm run test:short-analysis    # scored candidates + face/center crop planning
npm run test:face              # YuNet face detection and face-aware crop planning
npm run test:model-pack        # offline GGUF import: SHA-256, magic bytes, removal
npm run test:llm-runtime       # local server lifecycle, streaming, cancel, idle unload (fake server)
npm run test:assistant         # digest, chapters, strict validation and the one-repair retry
npm run test:google            # Google packaging path with a fake key and fake fetch (no network)
npm run test:custom            # OpenAI-compatible provider path with a fake key and fake fetch (no network)
npm run test:update            # in-app updater: release check, verified download and fallback (no network)
npm run test:ai-panel          # one-click card helpers: overlay text, candidate prep, render selection
npm run test:thumbnail         # face-aware candidate grid and 1280x720 overlay composition
npm run test:persistence       # v1 -> v2 upgrade, AI round trip, dirty tracking, clamping
npm run test:translation       # loads the bundled M2M100 model and translates real captions (offline)
npm run test:render-quality    # renders every resolution/fps/audio/quality option and probes the real output
npm run test:player-render     # preview player markup (marks, cut handles, clip edges, media layers, captions)
npm run test:player            # local media protocol + autoplay
npm run test:ui                # hidden Electron window, React mount + preload bridge
npm run test:e2e               # real IPC through the built app, including offline caption generation and a captioned render
```

For the packaged app:

```powershell
npm run test:packaged          # starts release/win-unpacked, runs the CDP E2E (including bundled offline captions), then exits
npm run test:packaged-ui       # drives the packaged UI and saves a screenshot to %TEMP%

# manual equivalent
"release\win-unpacked\Thumbnail Studio.exe" --remote-debugging-port=9223
node scripts/cdp-ui-test.cjs 9223 "$env:TEMP\thumbnail-studio-ui.png"
```

## How auto-trim works

1. **Dead air** — `ffmpeg silencedetect` finds pauses longer than the configured threshold and leaves a small padding so words are not clipped.
2. **Static footage** — 1 fps frames are reduced to 160x90 and compared with mean absolute pixel difference; runs of near-identical frames become removable sections.
3. **Duplicate clips** — frames are signature-indexed and verified with mean squared error against earlier frames, so only near-identical pasted footage is flagged.
4. **Safety net** — if detection would remove more than 90% of the video, nothing is auto-removed and the review UI lets you decide.

Every detected section can be toggled between `REMOVE` and `KEEP` before rendering. Nothing is final until you press **Render & save**.

## Preview player & trim track

- The preview starts playing automatically and **skips removed sections** without stopping, so you see the finished cut before rendering.
- The trim track under the player shows kept footage (green) and removed footage (red hatch), with a live playhead.
- Drag either white handle on a red section to change where that cut starts or ends. The preview and the export both follow the edited values.
- Click **+ Add mark** under the timeline to drop a red line at the white playhead. A second mark closes the range; everything between two marks is removed from the preview and export.
- **Remove** on a marked range (or **+ Add back** under Removed parts) deletes both marks and restores that footage.
- **Remove all / Keep all / Reset to auto-detect** sit above the section list.
- If every section is set to `REMOVE`, the player explains why it cannot preview and the render button is disabled.

## Sequential videos & images

A video or image added to a layer is treated as a full-screen continuation, not a corner overlay:

- When added, it is placed automatically **after the current ending** of the main video (or after existing layer clips), so a second video or still image plays immediately after what is already there.
- The playhead keeps moving past the main video's last kept frame; the main video holds its last frame while the layer media plays.
- While a video or image layer is active, it **takes over the whole preview frame**, replacing the main video.
- The export matches the preview: videos and images are composited full-frame, and the output is extended for any layer clip that sits after the main video.

## Clip-edge trim handles

The main video lane has a teal handle at each end of the clip, like an editor timeline:

- Drag the **left handle** right to trim the start of the clip.
- Drag the **right handle** left to trim the end of the clip.
- The trimmed-away area darkens immediately, and the preview/output shrink to match.
- Each edge trim appears in **Removed parts**, so **+ Add back** can undo it in one click.
- Auto cuts and marked ranges still work inside the trimmed clip; all trimming math uses the same keep ranges.

## Extra layers (audio, video, images)

The timeline supports multiple layers below the video track.

- Click **+ Add layer** under the timeline. A new track appears with mute, volume and remove controls.
- Click **+ Media** on a layer, or **drag a file directly onto the layer lane**. The file type is detected automatically.
- **Audio** (MP3, WAV, M4A, AAC, OGG, FLAC, WMA) is mixed into the export.
- **Video** plays full-screen, replacing the main preview while it is active; its audio track is mixed in when present. A video added to a layer starts after the main video's current ending so it continues the timeline.
- **Images** (PNG, JPG, WEBP, GIF, BMP, TIFF, AVIF) become full-screen stills with a default duration. An image added to a layer also starts after the current ending, so it continues the timeline like a video.
- Drag a clip **body** to move it along the timeline. Video and image clips can be moved past the main video's end.
- Drag a clip's **left or right handle** to trim it, including the in-point inside the source media.
- The preview plays layer media in sync and skips it along with removed video sections.
- On export, audible slices are mixed into the final MP4 and video/image clips are composited full-frame, correctly positioned after cuts. Layer media after the main video extends the export while the base frame is held.
- Layer name, volume, clip placement and trim are written to `edit-log.txt`.

## Marked cuts

1. Move the preview playhead to where the cut should start and click **+ Add mark**.
2. Move to the end and click **+ Add mark** again.
3. The red range between the two marks is removed from the preview and export.

Each marked range appears under **Marks** and **Removed parts**. **Remove** / **+ Add back** deletes both marks and restores that footage. Marks are included in the render and in `edit-log.txt`.

## Removed parts

Every section currently marked `REMOVE` is listed under **Removed parts** with its time range, type, reason and duration.

- **+ Add back** restores that exact section to the timeline in one click. It turns into a green `kept` segment and is included in the preview and render.
- **▶ Play** plays that exact source range in the preview without changing the edit, so you can review what is being cut. Auto-detected cuts have the same button, even when they are currently set to `KEEP`.
- **Add all back** restores every removed section.
- Restoring does not delete the cut definition, so you can toggle it off again from the Cuts list.

## Removed-part playback

Every row under **Removed parts** and **Detected cuts** has a **▶ Play** button.

- Playback starts at the section's start time and runs through its end, ignoring the cut.
- The preview badge changes to **Removed part preview** and the layer overlays pause, so the dropped footage is shown on its own.
- The cut is not changed: playback is review-only. Press pause or click the timeline to return to the normal edited preview.

## Subtitles

Subtitles are generated and burned in entirely on this PC — no cloud calls, no API keys.

- **Generate captions** extracts the audio with ffmpeg and transcribes it with the bundled offline Whisper model (`ggml-small.en`). The engine and model ship inside the installer under `assets/whisper`, so there is no download, cloud call or API key. English is the default language.
- **Import SRT / VTT** reads standard subtitle files, or you can drag one onto the subtitles panel. HTML and WebVTT markup is stripped, and overlapping/empty cues are cleaned up.
- **Export subtitle** saves the captions currently shown as an `.srt` or `.vtt` file on this PC. The exported cues are already remapped onto the edited output (cuts removed) and use the selected caption language, so they line up with the exported video.
- Imported captions are treated as timed to the **original video**, then automatically mapped onto the edited output: cuts are removed from the caption timeline, and a cue that spans a cut is split so the text reappears after the removed gap.
- If a subtitle file is already timed to the edited output instead, switch **Caption timing** to *Already timed to the edited output*. Imported files that have no cues in any kept range but do fit the edited output are detected automatically and shown as-is.
- **Caption language** translates the active caption track on this PC with the bundled M2M100 model. Choose *Original* to show the captions exactly as imported or generated, or pick another language to machine-translate the text; the translated track keeps the original cue timings, so it still auto-syncs to every cut. Only the burned-in subtitle text changes - the video's audio track is never translated, replaced or re-encoded. Translations are cached per source track and language, so switching back is instant.
- Active captions are shown over the preview (both paused and during playback) and burned into the exported MP4 with the `ass` filter after all visual layers are composited.
- Starting a new import or clearing captions cancels a still-running generation so a late automatic result can never overwrite the file you imported. Exporting waits until the selected translation has finished.
- Caption progress and failures are reported in the app; a video with no audio track or no recognizable speech asks you to import a subtitle file instead.

## Playback while rendering

Pressing **Render & save** starts the normal edited preview automatically and keeps it playing (looping if needed) until ffmpeg finishes. The preview includes the applied cuts, full-screen layer videos/images and active captions, so you can watch the finished edit while it is written to disk. After rendering, **Play rendered video** opens the exported file inline.

## Export settings

The Export panel settings are applied to the actual render, not just shown in the UI:

- **Resolution** — 360p, 480p, 720p, 1080p, 1440p and 4K render at exactly those frame sizes with square pixels (SAR 1:1). Selecting **Source** keeps the original width, height and pixel shape. Higher-than-source targets use a Lanczos upscale with a light sharpen.
- **Frame rate** — 24 / 30 / 60 fps, or **Match source** which keeps the source rate exactly (including 23.976 / 29.97 / 59.94).
- **Quality** — High / Balanced / Fast map to x264 CRF 18 / 23 / 28, so the encoded bitrate and file size follow the selection.
- **Audio bitrate** — 192 kbps or 320 kbps AAC at 48 kHz stereo. The app uses Media Foundation's AAC encoder on Windows so 320 kbps is honoured at 48 kHz; it falls back to the bundled native encoder where that is unavailable.

`npm run test:render-quality` renders each option and probes the output streams to confirm the dimensions, frame rate, audio bitrate/sample rate and quality ordering.

## Thumbnail selection

Candidate frames are sampled through the video, then scored locally on:

- sharpness (Laplacian variance)
- contrast
- brightness fit
- colorfulness
- center-of-frame edge energy

Black/blank frames and near-duplicates are rejected. The winner is rendered to a 1280x720 JPEG. If no usable frame exists, a branded placeholder is generated instead.

Use **Choose image…** under the thumbnail preview to replace the automatic pick with your own picture. Any common image type (PNG, JPEG, WebP, GIF, BMP, AVIF) can be chosen; it is copied next to the output as `<video>_thumbnail_manual.<ext>`. **Auto-select** goes back to the locally scored frame.

### AI thumbnail grid

**Find best frames** streams ~1 fps at 640x360, scores sharpness/contrast/brightness/colour, then sends only the top 40 frames through the bundled YuNet face detector. Face area, centring and edge clipping are blended with the base score, and a dHash filter keeps the grid visually diverse. The 6-up grid stores its previews under `thumb-candidates/` next to your output.

Select a frame, type (or **Suggest phrases** from the local model) a short overlay, choose Top/Center/Bottom and a font size, then **Generate thumbnail**. The composed JPEG is exactly 1280x720 and under 2 MB, with a bottom scrim and text kept clear of the progress bar and duration badge. Noto Sans, Devanagari and Gujarati fonts are bundled for overlays.

## One-click AI Panel

The **AI Panel** at the top of the inspector turns a raw video into a publishable package with one button. **AI is off by default**; use the **AI off / AI on** switch to decide when AI may run. With AI off, the button is disabled and the assistant/phrase actions in other cards are disabled too; editing, captions, trimming, shorts analysis and thumbnail composition still work.

1. If the project has no captions, it runs the same bundled offline Whisper model used by the Captions card.
2. It scores the transcript with the Auto-Shorts engine, plans a face-aware vertical crop and approves the top candidates.
3. Turn AI on, then choose **Google AI (free tier key)**, **Other provider (OpenAI-compatible)**, or **Local model (offline)**. Cloud providers write five titles, a hook, a description, tags and chapter titles from the transcript digest. For Google, paste a key from [Google AI Studio](https://aistudio.google.com/apikey). For another provider, enter its name, chat endpoint and model, choose `Authorization: Bearer` or `x-api-key`, then paste its key. For local mode, import a GGUF model (Qwen3 1.7B Instruct Q4_K_M is a good default).
4. It finds the best thumbnail frames, composes a 1280x720 JPEG using the AI title as the overlay, and renders the first 1–8 approved shorts to `outputDir\shorts\`.

Saved keys are **write-only**: after you click **Save**, the input clears and the app only reports `Saved key is hidden`. The key is never returned by `getSettings()`, never shown in DevTools, and is encrypted with Windows DPAPI when available. No video, audio or image is uploaded. Local mode makes no network calls.

Every media step reuses the existing local engines. Captions and shorts analysis finish before a model is loaded, and the local model is unloaded before the ffmpeg-heavy thumbnail and render steps. The card shows live progress, can be cancelled between or inside the render queue, and leaves finished files in place. If AI is off, no key is saved, or no local model is installed, the panel still produces shorts and a thumbnail and clearly says that text packaging was skipped.

### How to test the AI Panel

```powershell
npm run typecheck                 # types, including the AI toggle and both cloud providers
npm run test:google               # Gemini request/validation/error handling with fake fetch
npm run test:custom               # OpenAI-compatible request/header/validation with fake fetch
npm run test:update               # release check and verified in-app download with fake fetch
npm run test:ai-panel             # card helpers: overlay text, candidate prep, render selection
npm run test:assistant            # digest, chapters and strict JSON validation
npm run dev                       # manual UI check
```

Manual smoke test:

1. Open a short video with clear speech and choose an output folder in **Export**.
2. In **AI Panel**, confirm the generate button is disabled while **AI off**. Toggle **AI on**.
3. To test Google mode, paste a free-tier Gemini key from `aistudio.google.com/apikey`, click **Save**, and confirm the field clears and shows **Saved key is hidden**. Click **Generate shorts, thumbnail + packaging**. Expect shorts in `outputDir\shorts\`, a 1280x720 thumbnail in `outputDir`, and title/description/tags in the card.
4. To test another provider, select **Other provider (OpenAI-compatible)**, enter its endpoint and model, paste its key, click **Save**, and run the same button. Use **Remove** to delete a saved key; the app never displays it again.
5. To test local mode, switch to **Local model (offline)**, import a `.gguf` model (Qwen3 recommended), and run the same button with no internet access.
6. Toggle **AI off** again and confirm no model/API call starts; the **AI Assistant** generate button and **Suggest phrases** button are disabled.

## Auto-Shorts

The **Auto-Shorts** card finds self-contained moments from the caption transcript:

1. Sentences are grouped into candidate windows constrained by the min/target/max duration.
2. Each window is scored on hook strength, keyword density, speech rate, pause ratio, completeness, energy and scene stability, with overlap suppression so two picks do not cover the same moment.
3. The best candidates become cards with a score, reasons, transcript text, face count and a planned static 9:16 crop (face-aware, centre fallback).
4. Approve the cards you want, edit titles inline, preview the source range, then **Render queue**.

Shorts render one at a time to `outputDir\shorts\` as `1080x1920` (or `720x1280`) H.264/AAC with optional burned-in captions (chunked 2–4 words by default). **Preview** temporarily turns the program monitor into a 9:16 frame using the planned crop, then returns it to the normal horizontal editor view when the clip ends or you resume editing. Cancel stops the current render, deletes its partial file and leaves the rest of the queue untouched. Crop is static per clip in this version; there is no moving-crop tracking.

### Checking the foundation in the app

- **Phase 0 (word-timed captions):** generate captions on a video, open **Auto-Shorts**, keep **Captions → Burned in** and **Style → Chunked (2–4 words)**, then render a short. The words change on screen in sync with speech, and the file is a real vertical video. The headless equivalent is `npm run test:short` (DTW timestamps, the `-1` fallback, chunking, ASS layout and the vertical render).
- **Phase 1 (scoring):** after **Analyze moments**, each card shows a percentage score, the reasons that earned it, and an editable title. The score comes from hook, keyword density, speech rate, pause ratio, completeness, energy and scene stability. `npm run test:scoring` covers the scoring and selection rules.
- **Phase 2 (face-aware crop):** each card shows `N faces` when faces were found, and **Crop preview** renders the exact static crop that will be encoded. Switching **Crop** between **Face aware** and **Center** re-plans it. `npm run test:face` covers YuNet detection and the crop planner.

## Offline AI Assistant

The assistant runs a bundled `llama-server.exe` on `127.0.0.1` with a random port and a per-launch token. The model is never bundled with the installer:

1. Download a GGUF model (recommended for testing: **Qwen3 1.7B Instruct Q4_K_M**, e.g. Qwen3-1.7B-Q4_K_M.gguf from Hugging Face).
2. Open **AI Assistant → Import .gguf…** (or **Import folder…** for a folder with `manifest.json` + `model.gguf`).
3. The import streams a SHA-256 while copying, verifies size + the `GGUF` magic, and stores the model under `%LOCALAPPDATA%\Thumbnail Studio\models\<id>`. Any GGUF the bundled local runtime can run is accepted; Qwen3 is the tested default.

The server starts on the first generation only, idles out after two minutes, and is killed with its process tree on quit. Generation streams a live preview, validates the model's one JSON response strictly, retries once with a repair prompt, and computes chapter timestamps in code from caption boundaries (the model only supplies chapter names). **Use** writes a title into the project name; copy buttons copy titles, hook, description, tags, hashtags and chapters.

On a PC with less than 12 GB of RAM, choosing the 4B pack shows a warning and defaults to the smallest installed pack that fits; the larger pack can still be forced for that run.

Local assistant mode uploads nothing and uses no API key. If no pack is installed, the rest of the app is unaffected; the panel just shows an import prompt. Cloud modes in the AI Panel use a key only when you turn AI on and select Google or another provider; saved keys are hidden after they are stored.

**Disk usage and removal:** a Qwen3 1.7B Q4_K_M model is roughly ~1.3 GB and larger 4B-class models are roughly ~2.5 GB, stored only under `%LOCALAPPDATA%\Thumbnail Studio\models`. Use **Remove** next to a model in the AI panel to delete it; the installer itself stays model-free. Models can be re-imported later without reinstalling the app.

## Local files

- Settings (AI toggle/provider and non-secret custom endpoint/model; API keys are encrypted when Windows supports it and never returned to the renderer): `%LOCALAPPDATA%\Thumbnail Studio\config.json`
- Model packs: `%LOCALAPPDATA%\Thumbnail Studio\models\<id>\model.gguf`
- Model phrase cache: `%LOCALAPPDATA%\Thumbnail Studio\models\cache\thumbnail-phrases.json`
- LLM server log (rotated at 2 MB; no prompt/transcript text unless `THUMBNAIL_STUDIO_DEBUG_LLM=1`): `%LOCALAPPDATA%\Thumbnail Studio\logs\llm.log`
- Report drafts and attachments: `%LOCALAPPDATA%\Thumbnail Studio\reports`
- Default output: your Windows `Videos` folder (changeable in the app)
- Shorts: `outputDir\shorts\`
- Project files: wherever you choose when saving, with the `.tstudio` extension
- Export log: `edit-log.txt` is written next to the rendered video

## Known limitations

- 4K export from a lower-resolution source is an upscale (Lanczos + light sharpen), not real 4K detail.
- Video and image layers always play full-frame; their position and scale are not editable yet.
- Automatic captions use the bundled Whisper `small.en` model, which is accurate for clear English speech but is English-only. Import an SRT/VTT file for non-English audio or when you need corrected wording; the imported text can then be machine-translated.
- Offline caption translation covers the languages in the bundled M2M100 model (about 40 common languages are offered in the app). Quality is machine translation, not a professional localization, so review important wording before publishing.
- Builds for macOS/Linux cannot use automatic captions (they can still import SRT/VTT).
- Static-shot detection is heuristic; review the highlighted sections before rendering.
- Auto-Shorts uses a static crop per clip and requires captions for its best ranking; without captions it falls back to fixed windows.
- The AI assistant and thumbnail phrases need an imported local GGUF model. Qwen3 1.7B is a fast default; larger models may give better packaging but need more RAM/disk. Non-Qwen GGUFs can be imported, but compatibility depends on the bundled llama.cpp runtime. No model is bundled with the installer.
- Only 16:9 output for the main edit in this version; shorts are vertical 9:16.
