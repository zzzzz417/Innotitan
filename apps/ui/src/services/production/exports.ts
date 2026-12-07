import type { Axis, BomRow, ProductionMesh } from './types';

export interface SectionDrawing {
  loops: number[][][];
  axis: Axis;
  offset: number;
  width: number;
  height: number;
}

function contourBounds(loops: number[][][]) {
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const loop of loops) {
    for (const [x, y] of loop) {
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
    }
  }
  return { minX, minY, maxX, maxY };
}

export function makeSection(mesh: ProductionMesh, axis: Axis, offset: number): SectionDrawing {
  if (!mesh.closed)
    throw new Error('Repair the mesh before section export / 请先修复网格再导出截面');
  if (!Number.isFinite(offset) || offset <= mesh.min[axis] || offset >= mesh.max[axis])
    throw new Error('Section must be inside model bounds / 截面位置必须在模型内部');
  const axes = [0, 1, 2].filter((a) => a !== axis);
  const eps = Math.max(...mesh.max.map((v, i) => v - mesh.min[i])) * 1e-8;
  const points = new Map<string, number[]>(),
    edges = new Map<string, [string, string]>();
  const key = (p: number[]) => p.map((v) => Math.round(v / eps)).join(',');
  for (let i = 0; i < mesh.triangles.length; i += 3) {
    const tri = mesh.triangles.slice(i, i + 3).map((n) => mesh.positions.slice(n * 3, n * 3 + 3));
    const hits: number[][] = [];
    for (let j = 0; j < 3; j++) {
      const a = tri[j],
        b = tri[(j + 1) % 3],
        da = a[axis] - offset,
        db = b[axis] - offset;
      if (Math.abs(da) < eps && Math.abs(db) < eps)
        throw new Error(
          'Section coincides with an edge; move it slightly / 截面与模型边重合，请稍微调整位置'
        );
      if ((da < 0 && db > 0) || (da > 0 && db < 0) || Math.abs(da) < eps) {
        const ratio = Math.abs(da) < eps ? 0 : da / (da - db);
        const p = axes.map((aIndex) => a[aIndex] + ratio * (b[aIndex] - a[aIndex]));
        if (!hits.some((q) => key(p) === key(q))) hits.push(p);
      }
    }
    if (hits.length !== 2) continue;
    const [a, b] = hits.map(key);
    if (a === b) continue;
    points.set(a, hits[0]);
    points.set(b, hits[1]);
    edges.set([a, b].sort().join('|'), [a, b]);
  }
  const adjacency = new Map<string, string[]>();
  for (const [a, b] of edges.values()) {
    adjacency.set(a, [...(adjacency.get(a) ?? []), b]);
    adjacency.set(b, [...(adjacency.get(b) ?? []), a]);
  }
  if (!edges.size || [...adjacency.values()].some((v) => v.length !== 2))
    throw new Error(
      'Section contours are empty, open or ambiguous / 截面轮廓为空、不封闭或存在分叉'
    );
  const visited = new Set<string>(),
    loops: number[][][] = [];
  for (const start of adjacency.keys()) {
    if (visited.has(start)) continue;
    const loop: number[][] = [];
    let previous = '',
      current = start;
    do {
      visited.add(current);
      loop.push(points.get(current)!);
      const next = adjacency.get(current)!.find((p) => p !== previous)!;
      previous = current;
      current = next;
    } while (current !== start && !visited.has(current));
    if (current !== start) throw new Error('Ambiguous contour / 轮廓关系不明确');
    // Remove collinear intersections introduced by surface triangulation.
    const clean = loop.filter((b, i) => {
      const a = loop[(i + loop.length - 1) % loop.length],
        c = loop[(i + 1) % loop.length];
      return (
        Math.abs((b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0])) >
        eps * (Math.hypot(b[0] - a[0], b[1] - a[1]) + Math.hypot(c[0] - b[0], c[1] - b[1]))
      );
    });
    if (clean.length < 3) throw new Error('Degenerate contour / 退化轮廓');
    loops.push(clean);
  }
  const { minX, minY, maxX, maxY } = contourBounds(loops);
  return {
    loops,
    axis,
    offset,
    width: maxX - minX,
    height: maxY - minY,
  };
}

export function exportSectionDxf(drawing: SectionDrawing): string {
  const lines: Array<string | number> = [
    '0',
    'SECTION',
    '2',
    'HEADER',
    '9',
    '$ACADVER',
    '1',
    'AC1015',
    '9',
    '$INSUNITS',
    '70',
    '4',
    '9',
    '$MEASUREMENT',
    '70',
    '1',
    '0',
    'ENDSEC',
    '0',
    'SECTION',
    '2',
    'ENTITIES',
  ];
  for (const loop of drawing.loops) {
    lines.push(
      '0',
      'LWPOLYLINE',
      '100',
      'AcDbEntity',
      '8',
      'SECTION_MM',
      '100',
      'AcDbPolyline',
      '90',
      loop.length,
      '70',
      1
    );
    for (const [x, y] of loop) lines.push('10', x, '20', y);
  }
  lines.push('0', 'ENDSEC', '0', 'EOF');
  return lines.join('\r\n') + '\r\n';
}
const xml = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]!
  );

export function exportSectionSvg(d: SectionDrawing, title: string, notes: string): string {
  const { minX, maxY } = contourBounds(d.loops);
  const scale = Math.min(230 / Math.max(d.width, 1), 120 / Math.max(d.height, 1));
  const path = d.loops
    .map(
      (loop) =>
        loop
          .map(
            ([x, y], i) => `${i ? 'L' : 'M'}${30 + (x - minX) * scale},${30 + (maxY - y) * scale}`
          )
          .join(' ') + ' Z'
    )
    .join(' ');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="297mm" height="210mm" viewBox="0 0 297 210"><rect width="297" height="210" fill="white"/><g fill="none" stroke="#202830" stroke-width="0.3"><rect x="10" y="10" width="277" height="190"/><path d="${path}"/><path d="M30 ${35 + d.height * scale}H${30 + d.width * scale} M25 30V${30 + d.height * scale}"/></g><g font-family="sans-serif" font-size="3.5" fill="#202830"><text x="15" y="18">${xml(title)}</text><text x="30" y="${41 + d.height * scale}">${d.width.toFixed(3)} mm</text><text x="12" y="${30 + (d.height * scale) / 2}">${d.height.toFixed(3)}</text><text x="15" y="177">SECTION ${'XYZ'[d.axis]} = ${d.offset.toFixed(3)} mm · SCALE ${scale.toFixed(4)}:1 · NOMINAL DIMENSIONS</text><text x="15" y="185">${xml(notes.slice(0, 130))}</text><text x="15" y="193">Review drawing · No kerf compensation · Not a bend flat pattern</text></g></svg>`;
}

export function validateBom(rows: BomRow[]): boolean {
  return (
    rows.length > 0 &&
    rows.every(
      (r) =>
        (r.category ?? r.material).trim() &&
        (r.specification ?? r.name).trim() &&
        (r.unit === undefined || r.unit.trim()) &&
        Number.isFinite(r.quantity) &&
        r.quantity > 0 &&
        (!/^(pcs?|pieces?|件|个|支|套)$/i.test(r.unit ?? 'pcs') ||
          Number.isSafeInteger(r.quantity)) &&
        (r.weightKg == null || (Number.isFinite(r.weightKg) && r.weightKg >= 0))
    )
  );
}
export function exportBomCsv(rows: BomRow[]): string {
  if (!validateBom(rows))
    throw new Error(
      'Complete material category, specification and valid quantity/weight / 请填写材料大类、规格和有效数量、重量'
    );
  const cell = (value: string | number) => {
    let s = String(value);
    if (/^\s*[=+\-@\t\r]/.test(s)) s = "'" + s;
    return '"' + s.replace(/"/g, '""') + '"';
  };
  return (
    '\uFEFF' +
    [
      [
        'Material category / 物料（材料）大类',
        'Specification / 规格',
        'Quantity / 数量',
        'Unit / 数量单位',
        'Total weight kg / 重量 kg（行总重，空白为待确认）',
        'Weight basis / 重量依据',
        'Sources / 参考来源',
        'Part number / 零件号',
        'Name / 名称',
        'Material / 材料',
        'Process / 工艺',
        'Revision / 版本',
        'Tolerance / 公差',
        'Finish / 表面要求',
      ],
      ...rows.map((r) => [
        r.category ?? r.material,
        r.specification ?? r.name,
        r.quantity,
        r.unit ?? 'pcs',
        r.weightKg ?? '',
        r.weightBasis ?? '',
        (r.weightSources ?? []).map((s) => `${s.title}: ${s.url}`).join('\n'),
        r.partNumber,
        r.name,
        r.material,
        r.process,
        r.revision,
        r.tolerance,
        r.finish,
      ]),
    ]
      .map((r) => r.map(cell).join(','))
      .join('\r\n') +
    '\r\n'
  );
}
