import type { BomRow } from './types';
import type { DrawingSheetOptions } from './drawingSheet';

const xml = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]!
  );
function wrap(value: string, limit: number): string[] {
  const lines: string[] = [];
  let line = '',
    width = 0;
  for (const char of value) {
    const size = char.codePointAt(0)! > 255 ? 2 : 1;
    if (char === '\n' || width + size > limit) {
      lines.push(line);
      line = '';
      width = 0;
      if (char === '\n') continue;
    }
    line += char;
    width += size;
  }
  lines.push(line);
  return lines;
}

/** Complete confirmed procurement schedule; no implied mapping from stock to mesh solids. */
export function makeDrawingMaterialSheets(
  rows: BomRow[],
  options: DrawingSheetOptions
): Array<(page: number, count: number) => string> {
  if (options.bomStatus !== 'confirmed' || !rows.length) return [];
  const en = options.locale === 'en';
  const label = (zh: string, english: string) => (en ? english : zh);
  const pages: string[][] = [[]];
  let y = 52;
  const text = (x: number, top: number, value: string, size = 3) =>
    `<text x="${x}" y="${top}" font-size="${size}">${xml(value)}</text>`;
  for (const row of rows) {
    const columns = [
      wrap((row.category ?? row.material) || label('材料未确认', 'Material unconfirmed'), 31),
      wrap(`${row.partNumber} · ${row.specification ?? row.name}`, 124),
      wrap(`${row.quantity} ${row.unit ?? 'pcs'}`, 24),
      wrap(row.weightKg == null ? label('待确认', 'Unknown') : `${row.weightKg} kg`, 26),
    ];
    const length = Math.max(...columns.map((c) => c.length));
    // Long text continues explicitly across pages; quantities/weights appear only once per row.
    for (let start = 0; start < length; ) {
      if (y + 14 > 258) {
        pages.push([]);
        y = 52;
      }
      const count = Math.min(length - start, Math.floor((258 - y - 7) / 4));
      const height = 7 + count * 4;
      const page = pages[pages.length - 1];
      page.push(
        `<rect x="15" y="${y}" width="390" height="${height}" fill="none" stroke="#111" stroke-width="0.2"/>`
      );
      [76, 296, 348].forEach((x) =>
        page.push(`<path d="M${x} ${y}v${height}" stroke="#111" stroke-width="0.2"/>`)
      );
      columns.forEach((lines, column) => {
        lines
          .slice(start, start + count)
          .forEach((line, i) => page.push(text([18, 79, 299, 351][column], y + 5 + i * 4, line)));
      });
      if (start > 0 && columns[0].length <= start)
        page.push(text(18, y + 5, label('续上页', 'Continued')));
      y += height;
      start += count;
    }
  }
  return pages.map((body) => (page, count) => {
    const headers = [
      label('物料（材料）大类', 'Material category'),
      label('规格 / BOM 编号', 'Specification / BOM ID'),
      label('数量', 'Quantity'),
      label('重量（行总重）', 'Total row weight'),
    ];
    return `<svg xmlns="http://www.w3.org/2000/svg" width="420mm" height="297mm" viewBox="0 0 420 297"><rect width="420" height="297" fill="white"/><g font-family="Arial, Noto Sans CJK SC, sans-serif" fill="#111"><rect x="10" y="10" width="400" height="277" fill="none" stroke="#111" stroke-width="0.3"/>${text(15, 22, 'INNOSTUDIO', 5)}${text(15, 32, label('已确认 BOM · 生产物料清单', 'Confirmed BOM · Manufacturing material schedule'), 4)}${text(325, 22, `${label('图号', 'Drawing')} ${options.partNumber || '—'}`, 3)}${text(325, 31, `${label('版本', 'Revision')} ${options.revision} · ${page} / ${count}`, 3)}<rect x="15" y="40" width="390" height="12" fill="#eee" stroke="#111" stroke-width="0.2"/>${headers.map((h, i) => text([18, 79, 299, 351][i], 47, h)).join('')}${body.join('')}${text(15, 270, label('数量为采购 / 备料用量；重量为该行全部数量的总重。待确认不等于零。', 'Quantities describe procurement / stock; weight is the total for the entire row. Unknown is not zero.'), 2.8)}${text(15, 278, label('零件与物料的对应关系须明确关联；AI 重量估算仍需核验。', 'Map each part explicitly to its material. AI weight estimates still require verification.'), 2.8)}</g></svg>`;
  });
}
