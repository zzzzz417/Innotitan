/// <reference lib="webworker" />
import { parseReferenceAsset } from './parse';
import {
  buildMachiningSource,
  validateMachiningRender,
  type MachiningPlacement,
  type MachiningSource,
} from './machining';
import type { ReferenceAssetInput } from './types';
declare const self: DedicatedWorkerGlobalScope;
export type MachiningJobInput =
  | {
      kind: 'prepare';
      input: ReferenceAssetInput;
      placement: MachiningPlacement;
      identifier: string;
    }
  | { kind: 'validate'; off: string; bounds: MachiningSource['summary']['bounds'] };
self.onmessage = async (event: MessageEvent<MachiningJobInput>) => {
  try {
    if (event.data.kind === 'validate') {
      self.postMessage({ result: validateMachiningRender(event.data.off, event.data.bounds) });
      return;
    }
    const parsed = await parseReferenceAsset(event.data.input, async () => {
      const [{ default: init }, { default: wasmUrl }] = await Promise.all([
        import('occt-import-js'),
        import('occt-import-js/dist/occt-import-js.wasm?url'),
      ]);
      return init({ locateFile: () => wasmUrl, print: () => {}, printErr: () => {} });
    });
    self.postMessage({
      result: buildMachiningSource(parsed, event.data.placement, event.data.identifier),
    });
  } catch (error) {
    self.postMessage({
      error: error instanceof Error ? error.message : 'Machining conversion failed',
    });
  }
};
