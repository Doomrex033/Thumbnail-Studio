# Bundled offline caption translation

This folder contains the offline translation model used by **Caption language**.

- `m2m100_418M/` — [M2M100 418M](https://huggingface.co/facebook/m2m100_418M) by Facebook AI Research,
  MIT License, quantized to ONNX by [Xenova/m2m100_418M](https://huggingface.co/Xenova/m2m100_418M).
  - `config.json`, `generation_config.json`, `tokenizer.json`, `tokenizer_config.json`,
    `special_tokens_map.json`, `sentencepiece.bpe.model`, `vocab.json`
  - `onnx/encoder_model_quantized.onnx`, `onnx/decoder_model_merged_quantized.onnx`
- The model runs through `@huggingface/transformers` and ONNX Runtime, both installed as normal
  npm dependencies (Apache-2.0 / MIT).
- `sentencepiece.bpe.model` is the SentencePiece vocabulary shipped with M2M100, Apache-2.0.

Nothing in this folder is downloaded at runtime. The app reads the model from
`resources/assets/translation` after installation and makes no network requests; caption text never
leaves the machine. The video's audio track is never translated or modified.
