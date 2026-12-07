import { projectDrawingBook } from './drawingBook';
self.onmessage = (event: MessageEvent<Parameters<typeof projectDrawingBook>[0]>) => {
  try {
    self.postMessage({ result: projectDrawingBook(event.data) });
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
};
