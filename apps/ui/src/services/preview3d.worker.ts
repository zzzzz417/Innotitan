import {
  createLowPolyPreviewModel,
  HIGH_FACE_TRIANGLE_THRESHOLD,
  LOW_POLY_TRIANGLE_TARGET,
  parseOffPreviewModel,
  serializeParsedPreview3dModel,
  type PreviewWorkerResponse,
  type SerializedPreview3dModel,
} from './preview3dModel';

interface ParseRequest {
  content: string;
  fallbackColor: string;
  version: string;
  progressive: boolean;
}

self.onmessage = (event: MessageEvent<ParseRequest>) => {
  try {
    const parsed = parseOffPreviewModel({
      ...event.data,
      // Serialization builds the BVH after the optional proxy is prepared so
      // parsing, normals, bounds and raycast acceleration all stay off-thread.
      buildBvh: false,
    });
    const groupTriangleCounts = parsed.groups.map(
      (group) => (group.geometry.index?.count ?? group.geometry.getAttribute('position').count) / 3
    );
    const triangleCount = groupTriangleCounts.reduce((total, count) => total + count, 0);
    const postResult = (type: PreviewWorkerResponse['type'], result: SerializedPreview3dModel) => {
      const transferables = result.groups.flatMap((group) => [
        group.positions,
        group.normals,
        group.boundsTree.index.buffer as ArrayBuffer,
        ...group.boundsTree.roots,
      ]);
      self.postMessage({ type, result } satisfies PreviewWorkerResponse, transferables);
    };

    // The reducer's budget applies per material group. A large colored model can
    // exceed the total threshold while every group is already under its budget;
    // cloning that model would send the full geometry twice without any benefit.
    const hasReducibleGroup = groupTriangleCounts.some((count) => count > LOW_POLY_TRIANGLE_TARGET);
    if (
      event.data.progressive &&
      triangleCount > HIGH_FACE_TRIANGLE_THRESHOLD &&
      hasReducibleGroup
    ) {
      const lowPoly = createLowPolyPreviewModel(parsed);
      const proxyTriangles = lowPoly.groups.reduce(
        (total, group) =>
          total +
          (group.geometry.index?.count ?? group.geometry.getAttribute('position').count) / 3,
        0
      );
      const hasSmallerProxy = proxyTriangles < triangleCount;
      if (hasSmallerProxy) postResult('preview', serializeParsedPreview3dModel(lowPoly));
      lowPoly.dispose();
      if (hasSmallerProxy) {
        // Allow slow full-mesh preparation to remain progressive. The receiver
        // coalesces a proxy with a complete result that follows promptly.
        setTimeout(() => {
          postResult('complete', serializeParsedPreview3dModel(parsed));
          parsed.dispose();
        }, 0);
        return;
      }
    }

    postResult('complete', serializeParsedPreview3dModel(parsed));
    parsed.dispose();
  } catch (error) {
    self.postMessage({
      type: 'complete',
      error: error instanceof Error ? error.message : String(error),
    } satisfies PreviewWorkerResponse);
  }
};
