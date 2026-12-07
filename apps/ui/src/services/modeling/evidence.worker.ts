import { inspectModelingEvidence } from './evidence';

self.onmessage = (event: MessageEvent<{ off: string; version: string }>) => {
  try {
    self.postMessage({ result: inspectModelingEvidence(event.data.off, event.data.version) });
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
};
