// Taligenkänning (KB-whisper) i en egen tråd. Tråden stängs när Berätta är klart, så att minnet lämnas tillbaka till telefonen.
let pipe = null;
async function load(id, base, model, dtype) {
  if (pipe) return;
  const T = await import(base + 'transformers.min.js');
  T.env.allowLocalModels = true; T.env.allowRemoteModels = false; T.env.localModelPath = base + 'models/'; T.env.useBrowserCache = true;
  try { T.env.backends.onnx.wasm.wasmPaths = base; T.env.backends.onnx.wasm.numThreads = 1; T.env.backends.onnx.wasm.proxy = false } catch (e) {}
  const opts = dt => ({ dtype: dt, device: 'wasm', progress_callback: x => { if (x && x.file && x.total) self.postMessage({ id, progress: { file: x.file, loaded: x.loaded || 0, total: x.total } }) } });
  try { pipe = await T.pipeline('automatic-speech-recognition', model, opts(dtype)) }
  catch (e) { pipe = await T.pipeline('automatic-speech-recognition', 'kb-whisper-tiny', opts({ encoder_model: 'q8', decoder_model_merged: 'fp16' })) }
}
self.onmessage = async (e) => {
  const { id, type, base, model, dtype, audio } = e.data;
  try {
    if (type === 'load') { await load(id, base, model, dtype); self.postMessage({ id, done: true }); return }
    if (type === 'text') { const out = await pipe(audio, { language: 'swedish', task: 'transcribe' }); self.postMessage({ id, text: String(out && out.text || '') }); return }
  } catch (err) { self.postMessage({ id, error: String(err && err.message || err) }) }
};
