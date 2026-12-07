# Bundled offline speech recognition

This folder contains the offline speech engine used by **Generate captions**.

- `whisper-cli.exe`, `whisper.dll`, `ggml*.dll` — [whisper.cpp](https://github.com/ggml-org/whisper.cpp), MIT License.
- `ggml-small.en-q5_1.bin` — OpenAI Whisper `small.en` model converted to GGML and quantized, MIT License
  (https://huggingface.co/ggerganov/whisper.cpp).
- `msvcp140.dll`, `vcruntime140.dll`, `vcruntime140_1.dll`, `vcomp140.dll` — Microsoft Visual C++
  Redistributable runtime, deployed app-local so the engine works on clean Windows installs.

Nothing in this folder is downloaded at runtime. The app reads the executable and model from
`resources/assets/whisper` after installation and makes no network requests.
