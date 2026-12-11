# llama.cpp runtime

`llama-server.exe` and the DLLs in this folder come from the official
[llama.cpp](https://github.com/ggml-org/llama.cpp) Windows CPU x64 build.

- Build: `b13171` (`version: 1.1.1-dev`, commit `88405c1af`)
- Archive: `llama-b13171-bin-win-cpu-x64.zip`
- Source: https://github.com/ggml-org/llama.cpp/releases/tag/b13171
- License: MIT (see the upstream repository). `LICENSE-LLVM-OpenMP` covers the
  bundled OpenMP runtime.

The app starts this binary on `127.0.0.1` only, with a per-launch bearer token,
and stops it when idle or when the app quits. No model file is bundled here;
model packs are imported separately and stored under
`%LOCALAPPDATA%\Thumbnail Studio\models`.
