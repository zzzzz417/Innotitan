import { measurePartMesh, type ModelingAxis } from './partMeasurement';

self.onmessage = (event: MessageEvent<{ off: string; axis?: ModelingAxis | null }>) => {
  try {
    self.postMessage({ result: measurePartMesh(event.data.off, event.data.axis) });
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
};
