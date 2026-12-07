/// <reference lib="webworker" />
import initOpenCascade from 'replicad-opencascadejs';
import wasmUrl from 'replicad-opencascadejs/wasm?url';
import { setOC } from 'replicad';
import { convertCsgToStep } from './stepBrep';
import { ExactStepError } from './stepCsg';

declare const self: DedicatedWorkerGlobalScope;

self.onmessage = async (event: MessageEvent<{ csg: string; modelName: string }>) => {
  try {
    const oc = await initOpenCascade({
      locateFile: () => wasmUrl,
      print: () => {},
      printErr: () => {},
    });
    setOC(oc);
    const bytes = await convertCsgToStep(event.data.csg, event.data.modelName);
    self.postMessage({ bytes }, [bytes.buffer]);
  } catch (error) {
    self.postMessage({
      error:
        error instanceof Error ? error.message : 'The CAD kernel could not reconstruct this model.',
      nodePath: error instanceof ExactStepError ? error.nodePath : undefined,
    });
  }
};
