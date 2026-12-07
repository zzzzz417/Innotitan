/// <reference lib="webworker" />
import { parseReferenceAsset } from './parse';
import type { ReferenceAssetInput } from './types';
declare const self: DedicatedWorkerGlobalScope;

self.onmessage = async (event: MessageEvent<ReferenceAssetInput>) => {
  try {
    const result = await parseReferenceAsset(event.data, async () => {
      const [{ default: init }, { default: wasmUrl }] = await Promise.all([
        import('occt-import-js'),
        import('occt-import-js/dist/occt-import-js.wasm?url'),
      ]);
      return init({ locateFile: () => wasmUrl, print: () => {}, printErr: () => {} });
    });
    const buffers = result.meshes.flatMap((mesh) => [
      mesh.positions.buffer,
      mesh.indices.buffer,
      ...(mesh.colors ? [mesh.colors.buffer] : []),
    ]);
    self.postMessage({ result }, buffers);
  } catch (error) {
    self.postMessage({
      error: error instanceof Error ? error.message : 'Reference import failed / 参考模型解析失败',
    });
  }
};
