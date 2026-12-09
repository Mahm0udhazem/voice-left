// One engine, chosen once: the native build when it is there, the wasm build when it is not.
//
// Measured on this machine, same model, same single core, one 5.94 s chunk: wasm took 22.6 s,
// native took 6.1 s. The browser build was costing us three quarters of the speed for nothing,
// because this program is not a browser. The wasm path stays as the fallback for a machine where
// the native binary will not load, which is the one case where slow is better than nothing.
let ort = null;
let kind = 'unknown';
// kept so a fallback can say why it fell back, instead of hiding it
let nativeError = null;

try {
  ort = await import('onnxruntime-node');
  kind = 'native';
} catch (e) {
  nativeError = e && e.message ? e.message : String(e);
  ort = await import('onnxruntime-web');
  kind = 'wasm';
  // only the wasm build has these knobs, and only they need the path to the wasm files
  try {
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.simd = true;
  } catch {}
}

// Which engine this process got, said once and out loud. A silent fallback to the slow path is
// how the first run of the native build ended up blaming the model for a missing backend.
console.log(`[engine] ${kind}${nativeError ? ` (native build unavailable: ${nativeError})` : ''}`);

export { ort, kind, nativeError };
