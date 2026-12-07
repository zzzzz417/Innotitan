import {
  decodeProjectZip,
  exportProjectZip,
  verifyPackageReferenceHashes,
  type ProjectExportData,
} from '../utils/projectZip';
self.onmessage = async (
  event: MessageEvent<
    { operation: 'import'; bytes: Uint8Array } | { operation: 'export'; data: ProjectExportData }
  >
) => {
  try {
    const input = event.data;
    const data = input.operation === 'import' ? decodeProjectZip(input.bytes) : input.data;
    await verifyPackageReferenceHashes(data);
    self.postMessage({
      result: input.operation === 'import' ? data : exportProjectZip(data),
    });
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
};
