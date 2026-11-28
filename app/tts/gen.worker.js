// Läser upp fonem med en Piper-röst (sherpa-onnx i WebAssembly). Rösten laddas in i minnet när den behövs.
const BASE = self.TTS_BASE || new URL('./', self.location.href).href;
let tts = null, cur = '', ready, ok;
ready = new Promise(a => ok = a);
self.Module = {
  locateFile: (p) => BASE + p,
  getPreloadedPackage: () => new ArrayBuffer(0),
  onRuntimeInitialized: () => ok(),
};
importScripts(BASE + 'sherpa-onnx-wasm-main-tts.js', BASE + 'sherpa-onnx-tts.js');
async function fetchProg(url, id, part, parts) {
  const r = await fetch(url); if (!r.ok) throw new Error(r.status + ' ' + url);
  const tot = +r.headers.get('content-length') || 0; const rd = r.body && r.body.getReader();
  if (!rd) return new Uint8Array(await r.arrayBuffer());
  const ch = []; let l = 0;
  for (;;) { const { done, value } = await rd.read(); if (done) break; ch.push(value); l += value.length;
    if (tot) self.postMessage({ id, progress: (part + l / tot) / parts }) }
  const o = new Uint8Array(l); let k = 0; for (const c of ch) { o.set(c, k); k += c.length } return o;
}
async function load(id, base) {
  await ready;
  if (cur === base && tts) return;
  const [m, t] = [await fetchProg(base + 'model.onnx', id, 0, 1), await (await fetch(base + 'tokens.txt')).text()];
  try { tts && tts.free && tts.free() } catch (e) {}
  tts = null;
  try { FS.unlink('/m.onnx') } catch (e) {} try { FS.unlink('/tokens.txt') } catch (e) {}
  FS.writeFile('/m.onnx', m); FS.writeFile('/tokens.txt', t);
  const vits = { model: '/m.onnx', lexicon: '', tokens: '/tokens.txt', dataDir: '', noiseScale: 0.667, noiseScaleW: 0.8, lengthScale: 1.0 };
  const z = {};
  tts = createOfflineTts(self.Module, { offlineTtsModelConfig: { offlineTtsVitsModelConfig: vits,
    offlineTtsMatchaModelConfig: { acousticModel: '', vocoder: '', lexicon: '', tokens: '', dataDir: '', noiseScale: 0.667, lengthScale: 1 },
    offlineTtsKokoroModelConfig: { model: '', voices: '', tokens: '', dataDir: '', lengthScale: 1, lexicon: '', lang: '' },
    offlineTtsKittenModelConfig: { model: '', voices: '', tokens: '', dataDir: '', lengthScale: 1, lexicon: '' },
    offlineTtsZipVoiceModelConfig: { tokens: '', encoder: '', decoder: '', vocoder: '', dataDir: '', lexicon: '', featScale: 0.1, tShift: 0.5, targetRMS: 0.1, guidanceScale: 1 },
    offlineTtsPocketModelConfig: { lmFlow: '', lmMain: '', encoder: '', decoder: '', textConditioner: '', vocabJson: '', tokenScoresJson: '', voiceEmbeddingCacheCapacity: 50 },
    offlineTtsSupertonicModelConfig: { durationPredictor: '', textEncoder: '', vectorEstimator: '', vocoder: '', ttsJson: '', unicodeIndexer: '', voiceStyle: '' },
    numThreads: 1, debug: 0, provider: 'cpu' }, ruleFsts: '', ruleFars: '', maxNumSentences: 1 });
  cur = base;
}
self.onmessage = async (e) => {
  const { id, type, base, phonemes, speed } = e.data;
  try {
    if (type === 'load') { await load(id, base); self.postMessage({ id, done: true, sampleRate: tts.sampleRate }); return }
    if (type === 'gen') {
      await load(id, base);
      const a = tts.generateWithConfig('', { phonemeCodepoints: phonemes, sid: 0, speed: speed || 1.0 });
      self.postMessage({ id, samples: a.samples, sampleRate: a.sampleRate }, [a.samples.buffer]); return }
  } catch (err) { self.postMessage({ id, error: String(err && err.message || err) }) }
};
