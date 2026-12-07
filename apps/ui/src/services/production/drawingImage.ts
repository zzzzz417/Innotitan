/** Preserve Chinese text and SVG appearance without external fonts or a print dialog. */
export async function rasterizeDrawing(
  svg: string,
  format: 'png' | 'jpeg',
  dpi = 300
): Promise<{ bytes: Uint8Array; width: number; height: number }> {
  const width = Math.round((420 / 25.4) * dpi),
    height = Math.round((297 / 25.4) * dpi);
  await document.fonts?.ready;
  const image = new Image();
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  await image.decode();
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Canvas unavailable / 浏览器不支持图纸导出');
  try {
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, width, height);
    context.drawImage(image, 0, 0, width, height);
    const blob = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(
        (b) => (b ? resolve(b) : reject(new Error('Image export failed / 图纸图像导出失败'))),
        `image/${format}`,
        0.98
      )
    );
    return { bytes: new Uint8Array(await blob.arrayBuffer()), width, height };
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

/** Multipage A3 PDF. Each page is rasterized in sequence to bound canvas memory. */
export function imagesToDrawingPdf(
  images: Array<{ bytes: Uint8Array; width: number; height: number }>
): Uint8Array {
  if (!images.length) throw new Error('No drawing pages');
  const encoder = new TextEncoder(),
    chunks: Uint8Array[] = [],
    offsets = [0];
  let length = 0;
  const append = (value: string | Uint8Array) => {
    const bytes = typeof value === 'string' ? encoder.encode(value) : value;
    chunks.push(bytes);
    length += bytes.length;
  };
  const object = (id: number, content: string) => {
    offsets[id] = length;
    append(`${id} 0 obj\n${content}\nendobj\n`);
  };
  append('%PDF-1.4\n');
  object(1, '<< /Type /Catalog /Pages 2 0 R >>');
  object(
    2,
    `<< /Type /Pages /Kids [${images.map((_, i) => `${3 + i * 3} 0 R`).join(' ')}] /Count ${images.length} >>`
  );
  const w = (420 / 25.4) * 72,
    h = (297 / 25.4) * 72;
  images.forEach((image, i) => {
    const id = 3 + i * 3;
    object(
      id,
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Resources << /XObject << /Im0 ${id + 1} 0 R >> >> /Contents ${id + 2} 0 R >>`
    );
    offsets[id + 1] = length;
    append(
      `${id + 1} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${image.width} /Height ${image.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${image.bytes.length} >>\nstream\n`
    );
    append(image.bytes);
    append('\nendstream\nendobj\n');
    const commands = `q\n${w} 0 0 ${h} 0 0 cm\n/Im0 Do\nQ\n`;
    object(
      id + 2,
      `<< /Length ${encoder.encode(commands).length} >>\nstream\n${commands}endstream`
    );
  });
  const start = length,
    count = 3 + images.length * 3;
  append(`xref\n0 ${count}\n0000000000 65535 f \n`);
  for (let i = 1; i < count; i++) append(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
  append(`trailer\n<< /Size ${count} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`);
  const out = new Uint8Array(length);
  let cursor = 0;
  for (const chunk of chunks) {
    out.set(chunk, cursor);
    cursor += chunk.length;
  }
  return out;
}
export function imageToDrawingPdf(jpeg: Uint8Array, width: number, height: number): Uint8Array {
  return imagesToDrawingPdf([{ bytes: jpeg, width, height }]);
}
export async function exportDrawingPdf(svg: string | string[]): Promise<Uint8Array> {
  const images = [];
  for (const page of typeof svg === 'string' ? [svg] : svg)
    images.push(await rasterizeDrawing(page, 'jpeg'));
  return imagesToDrawingPdf(images);
}
