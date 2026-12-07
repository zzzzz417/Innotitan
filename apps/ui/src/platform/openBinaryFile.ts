import type { FileFilter, BinaryFileOpenResult } from './types';

/** Shared by the two Web entry points; binary input never passes through text decoding. */
export async function openBrowserBinaryFile(
  filters: FileFilter[],
  maxBytes: number
): Promise<BinaryFileOpenResult | null> {
  const read = async (file: File) => {
    if (file.size > maxBytes)
      throw new Error('File exceeds import size limit / 文件超出导入大小限制');
    return { path: null, name: file.name, data: new Uint8Array(await file.arrayBuffer()) };
  };
  if (typeof window.showOpenFilePicker === 'function') {
    try {
      const [handle] = await window.showOpenFilePicker({
        multiple: false,
        types: filters.map((f) => ({
          description: f.name,
          accept: { 'application/octet-stream': f.extensions.map((e) => '.' + e) },
        })),
      });
      return await read(await handle.getFile());
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return null;
      throw error;
    }
  }
  return new Promise((resolve, reject) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = filters.flatMap((f) => f.extensions.map((e) => '.' + e)).join(',');
    input.onchange = () => {
      const file = input.files?.[0];
      if (!file) {
        resolve(null);
        return;
      }
      void read(file).then(resolve, reject);
    };
    input.oncancel = () => resolve(null);
    input.click();
  });
}
