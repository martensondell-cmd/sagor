# Röstlabbets röster i Sagoverkstaden

Uppläsning och inspelning med gratis Piper-röster som körs i telefonen (sherpa-onnx 2.0.3, WebAssembly).

- `gen.worker.js`, `phon.worker.js`: egna trådar för röst och fonem (piper-phonemize/espeak-ng).
- `sherpa-onnx-wasm-main-tts.*`, `sherpa-onnx-tts.js`: från sherpa-onnx-släppet `sherpa-onnx-wasm-simd-2.0.3-vits-piper-en_US-libritts_r-medium`, med den inbyggda modellen bortplockad (rösten laddas in vid behov).
- `pp/`: piper-phonemize för webbläsaren (espeak-ng-data).
- `q/<röst>/`: `model.onnx` (int8, cirka 19 MB), `tokens.txt`, `MODEL_CARD` från `k2-fsa/sherpa-onnx` släppet `tts-models` (`vits-piper-<språk>-<röst>-medium-int8.tar.bz2`). Int8 i stället för fp32 (63 MB): samma igenkänning i test men en tredjedel av minnet, vilket iPhone behöver. Nya röster läggs här, alltid int8.
- `voices.json`: topplistan från Röstlabbet. Appen läser den vid start, sorterar rösterna efter blindtestets Elo och använder `standard` som förvald röst.

Licenser: Alma CC BY 4.0, NST CC0, Alba CC BY 4.0 (enligt modellkorten). Lisas modellkort anger ingen licens.

Minne: röstens trådar stängs när läsaren lämnas och när en ny saga skrivs. Stängs sidan mitt i (iPhone gör så när minnet tar slut) går appen över till telefonens röst tills någon väljer en Röstlabbet-röst igen.
