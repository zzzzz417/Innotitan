import type { Plugin } from 'vite';
import { Buffer } from 'node:buffer';

/**
 * openscad-wasm ships its ~10 MB WebAssembly binary as a base64 string inside openscad.js, and
 * its `wasm()` helper decodes and compiles that string again for every createOpenSCAD() call,
 * i.e. for every render. In production builds this plugin moves the binary into its own hashed
 * `.wasm` asset (separately cacheable, streamed and compiled while downloading) and compiles it
 * once per worker. Dev keeps the inline copy because the package is prebundled there.
 */
// Never put the multi-megabyte Base64 payload inside a quantified regexp capture.
// Some V8 regexp execution paths exhaust their stack before reaching the closing quote.
const WASM_HELPER_PREFIX = /function wasm\(imports\) \{\s*return _loadWasmModule\(0, null, '/;
const WASM_HELPER_SUFFIX = /^'(?:, imports)?\);\s*\}/;

export function openscadWasmAsset(): Plugin {
  return {
    name: 'innocad:openscad-wasm-asset',
    apply: 'build',
    transform(code, id) {
      if (!/[\\/]openscad-wasm[\\/]openscad\.js$/.test(id)) return null;
      const prefix = WASM_HELPER_PREFIX.exec(code);
      const payloadStart = prefix ? prefix.index + prefix[0].length : -1;
      const payloadEnd = payloadStart < 0 ? -1 : code.indexOf("'", payloadStart);
      const suffix =
        payloadEnd < 0 ? null : WASM_HELPER_SUFFIX.exec(code.slice(payloadEnd, payloadEnd + 256));
      const payload = payloadEnd < 0 ? '' : code.slice(payloadStart, payloadEnd);
      const padding = payload.indexOf('=');
      if (
        !prefix ||
        !suffix ||
        !payload ||
        payload.length % 4 ||
        /[^A-Za-z0-9+/=]/.test(payload) ||
        (padding !== -1 && (padding < payload.length - 2 || /[^=]/.test(payload.slice(padding))))
      ) {
        this.error(
          'openscad-wasm no longer inlines its binary the expected way; update openscadWasmAsset.'
        );
      }
      const referenceId = this.emitFile({
        type: 'asset',
        name: 'openscad.wasm',
        source: Buffer.from(payload, 'base64'),
      });
      const loader = `let compiledOpenScadWasm = null;
function wasm() {
  compiledOpenScadWasm ??= (async () => {
    const response = await fetch(import.meta.ROLLUP_FILE_URL_${referenceId});
    if (!response.ok) throw new Error('Failed to load OpenSCAD WASM: ' + response.status);
    if (typeof WebAssembly.compileStreaming === 'function') {
      try {
        return await WebAssembly.compileStreaming(response.clone());
      } catch {
        // A server without the application/wasm MIME type rejects streaming compilation.
      }
    }
    return WebAssembly.compile(await response.arrayBuffer());
  })().catch((error) => {
    compiledOpenScadWasm = null;
    throw error;
  });
  return compiledOpenScadWasm;
}`;
      return {
        code: code.slice(0, prefix.index) + loader + code.slice(payloadEnd + suffix[0].length),
        map: null,
      };
    },
  };
}
