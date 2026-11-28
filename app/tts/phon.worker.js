// Gör om text till fonem (espeak-ng via piper-phonemize). Körs i en egen tråd.
const BASE = self.TTS_BASE || new URL('./', self.location.href).href;
let ready, ok, fail; ready = new Promise((a, b) => { ok = a; fail = b });
self.Module = {
  locateFile: (p) => BASE + 'pp/' + p,
  onRuntimeInitialized() { try { piperPhonemizeInitialize() >= 0 ? ok() : fail(new Error('espeak')) } catch (e) { fail(e) } },
};
importScripts(BASE + 'pp/piper-phonemize-wasm-main.js', BASE + 'pp/piper-phonemize.js');
self.onmessage = async (e) => {
  const { id, text, voice } = e.data;
  try { await ready; const s = (piperPhonemize(text, voice) || []).filter(x => x.length); self.postMessage({ id, sentences: s }) }
  catch (err) { self.postMessage({ id, error: String(err && err.message || err) }) }
};
