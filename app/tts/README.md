# Röstlabbets röster i Sagoverkstaden

Uppläsning och inspelning med gratis Piper-röster som körs i telefonen (sherpa-onnx 2.0.3, WebAssembly).

- `gen.worker.js`, `phon.worker.js`: egna trådar för röst och fonem (piper-phonemize/espeak-ng).
- `sherpa-onnx-wasm-main-tts.*`, `sherpa-onnx-tts.js`: från sherpa-onnx-släppet `sherpa-onnx-wasm-simd-2.0.3-vits-piper-en_US-libritts_r-medium`, med den inbyggda modellen bortplockad (rösten laddas in vid behov).
- `pp/`: piper-phonemize för webbläsaren (espeak-ng-data).
- `v/<röst>/`: `model.onnx`, `tokens.txt`, `MODEL_CARD` från `k2-fsa/sherpa-onnx` släppet `tts-models` (`vits-piper-<språk>-<röst>-medium.tar.bz2`).
- `voices.json`: topplistan från Röstlabbet. Appen läser den vid start, sorterar rösterna efter blindtestets Elo och använder `standard` som förvald röst.

Licenser: Alma CC BY 4.0, NST CC0, Alba CC BY 4.0 (enligt modellkorten). Lisas modellkort anger ingen licens.
