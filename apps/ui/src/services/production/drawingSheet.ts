import { drawingOverviewFit, makeDrawingOverview } from './drawingOverview';
import type { ProjectedView, ViewName } from './drawingProjection';
import type { SectionDrawing } from './exports';
import type { BomRow, ManufacturingSettings } from './types';
import type { DrawingDraft } from './draft';
import type { DrawingCallout, DrawingDetail, OrthographicView } from './drawingBook';

export interface DrawingSheetOptions extends Partial<
  Pick<
    DrawingDraft,
    | 'quantity'
    | 'drawnBy'
    | 'drawnDate'
    | 'checkedBy'
    | 'checkedDate'
    | 'approvedBy'
    | 'approvedDate'
    | 'changeDescription'
  >
> {
  title: string;
  partNumber: string;
  revision: string;
  notes: string;
  hiddenLines: boolean;
  locale: 'en' | 'zh';
  manufacturing: ManufacturingSettings;
  modelCenter?: number[];
  view?: ViewName;
  primaryView?: OrthographicView;
  pageKind?: 'part' | 'assembly' | 'section' | 'detail' | 'overview';
  assembly?: boolean;
  sheetNumber?: number;
  sheetCount?: number;
  callouts?: DrawingCallout[];
  detail?: DrawingDetail;
  sectionError?: string;
  bom?: Array<{ number: number; row?: BomRow; center: number[] }>;
  bomStatus?: 'confirmed' | 'unconfirmed';
  materialRow?: BomRow;
}
const xml = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]!
  );
const n = (v: number) => Number(v.toFixed(4));
const dim = (v: number) => Number(v.toFixed(3)).toString();
export const standardScale = (fit: number) =>
  [0.001, 0.002, 0.005, 0.01, 0.02, 0.05, 0.1, 0.2, 0.25, 0.5, 1, 2, 2.5, 4, 5, 10, 20, 50, 100]
    .filter((v) => v <= fit)
    .pop() ?? fit;
const scaleLabel = (s: number) => (s >= 1 ? `${dim(s)}:1` : `1:${dim(1 / s)}`);

/** Shared by the SVG and click-to-anchor preview: sheet coordinates in millimetres. */
export function drawingViewLayout(view: ProjectedView) {
  const width = Math.max(1e-9, view.max[0] - view.min[0]);
  const height = Math.max(1e-9, view.max[1] - view.min[1]);
  const scale = standardScale(Math.min(240 / width, 140 / height));
  return {
    scale,
    width,
    height,
    x: 30 + (240 - width * scale) / 2,
    y: 45 + (140 - height * scale) / 2,
  };
}

/** A3 independent orthographic review sheet. Dimensions are actual mesh bounds, never inferred GD&T. */
export function makeDrawingSheet(
  views: ProjectedView[],
  section: SectionDrawing | null,
  options: DrawingSheetOptions
): string {
  const body: string[] = [];
  const label = (zh: string, en: string) => (options.locale === 'en' ? en : zh);
  const text = (
    x: number,
    y: number,
    value: string,
    size = 2.6,
    anchor = 'start',
    color = '#111'
  ) =>
    body.push(
      `<text x="${n(x)}" y="${n(y)}" font-size="${size}" text-anchor="${anchor}" fill="${color}">${xml(value)}</text>`
    );
  const line = (
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    color = '#111',
    width = 0.22,
    dash = ''
  ) =>
    body.push(
      `<path d="M${n(x1)} ${n(y1)}L${n(x2)} ${n(y2)}" stroke="${color}" stroke-width="${width}" fill="none"${dash ? ` stroke-dasharray="${dash}"` : ''}/>`
    );
  const rect = (x: number, y: number, w: number, h: number) =>
    body.push(
      `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="none" stroke="#111" stroke-width="0.25"/>`
    );
  const wrapped = (
    x: number,
    y: number,
    value: string,
    width: number,
    rows: number,
    size = 2.5
  ) => {
    const limit = width / (size * 0.55);
    let row = '',
      weight = 0,
      count = 0;
    const chars = Array.from(value.replace(/\r/g, ''));
    for (let i = 0; i < chars.length; i++) {
      const char = chars[i],
        w = char.charCodeAt(0) > 255 ? 2 : 1;
      if (weight + w > limit || char === '\n') {
        if (count === rows - 1) {
          text(x, y + count * 4, row + '…', size);
          return;
        }
        text(x, y + count * 4, row, size);
        count++;
        row = '';
        weight = 0;
      }
      if (char !== '\n') {
        row += char;
        weight += w;
      }
    }
    if (row) text(x, y + count * 4, row, size);
  };
  const dimensions = (
    x: number,
    y: number,
    w: number,
    h: number,
    width: number,
    height: number,
    horizontal = true,
    vertical = true
  ) => {
    const color = '#111';
    if (horizontal) {
      line(x, y + h + 1, x, y + h + 10, color, 0.13);
      line(x + w, y + h + 1, x + w, y + h + 10, color, 0.13);
      body.push(
        `<path d="M${n(x)} ${n(y + h + 7)}H${n(x + w)}" stroke="${color}" stroke-width="0.15" marker-start="url(#arrow)" marker-end="url(#arrow)"/>`
      );
      text(x + w / 2, y + h + 6, dim(width), 2.6, 'middle', color);
    }
    if (vertical) {
      line(x - 1, y, x - 11, y, color, 0.13);
      line(x - 1, y + h, x - 11, y + h, color, 0.13);
      body.push(
        `<path d="M${n(x - 8)} ${n(y)}V${n(y + h)}" stroke="${color}" stroke-width="0.15" marker-start="url(#arrow)" marker-end="url(#arrow)"/>`
      );
      body.push(
        `<text x="${n(x - 10)}" y="${n(y + h / 2)}" font-size="2.6" fill="${color}" text-anchor="middle" transform="rotate(-90 ${n(x - 10)} ${n(y + h / 2)})">${dim(height)}</text>`
      );
    }
  };
  const selected = views.find((v) => v.name === (options.view ?? 'front')) ?? views[0];
  const isSection = options.pageKind === 'section' && section;
  const detail = options.detail;
  const isDetail = options.pageKind === 'detail' && detail;
  let view = selected;
  if (isSection) {
    const bounds = section.loops.flat().reduce(
      (b, p) => ({
        min: b.min.map((v, i) => Math.min(v, p[i])),
        max: b.max.map((v, i) => Math.max(v, p[i])),
      }),
      { min: [Infinity, Infinity], max: [-Infinity, -Infinity] }
    );
    view = {
      name: selected.name,
      lines: [],
      min: bounds.min,
      max: bounds.max,
    };
  } else if (isDetail) {
    const size = selected.max.map((v, i) => v - selected.min[i]);
    const low = [detail.x, detail.y].map(
      (v, i) =>
        selected.min[i] + Math.min(1 - detail.span, Math.max(0, v - detail.span / 2)) * size[i]
    );
    view = { ...selected, min: low, max: low.map((v, i) => v + size[i] * detail.span) };
  }
  const isOverview = options.pageKind === 'overview';
  const layout = drawingViewLayout(view);
  const scale = isOverview ? standardScale(drawingOverviewFit(views)) : layout.scale;
  const { width, height, x: ox, y: oy } = layout;
  const point = (p: number[]) => [
    ox + (p[0] - view.min[0]) * scale,
    oy + (view.max[1] - p[1]) * scale,
  ];
  const names = {
    front: label('正视 / XZ', 'FRONT / XZ'),
    top: label('俯视 / XY', 'TOP / XY'),
    right: label('右视 / YZ', 'RIGHT / YZ'),
    iso: label('等轴测参考', 'ISOMETRIC REFERENCE'),
  };
  rect(10, 10, 400, 277);
  text(
    17,
    19,
    options.assembly
      ? label('装配图 · 总体与配合尺寸', 'ASSEMBLY · OVERALL & MATING DIMENSIONS')
      : label('零件图 · 尺寸单位 mm', 'PART DRAWING · DIMENSIONS IN mm'),
    3.2
  );
  text(402, 19, `${options.sheetNumber ?? 1} / ${options.sheetCount ?? 1}`, 3, 'end');
  line(10, 25, 410, 25);
  if (isOverview) {
    body.push(makeDrawingOverview(views, scale, options.locale));
  } else {
    const heading = isSection
      ? label('断面 A–A', 'SECTION A–A')
      : isDetail
        ? label('局部放大 B', 'DETAIL B')
        : `${selected.name === (options.primaryView ?? 'front') ? label('主视图 · ', 'PRIMARY · ') : ''}${names[selected.name]}`;
    text(23, 35, heading, 3.5);
    text(274, 35, scaleLabel(scale), 3, 'end');
    body.push(`<g data-drawing-view="${selected.name}" data-scale="${scale}">`);
    if (isSection) {
      const path = section.loops
        .map(
          (loop) =>
            loop
              .map((p, i) => {
                const [x, y] = point(p);
                return `${i ? 'L' : 'M'}${n(x)} ${n(y)}`;
              })
              .join('') + 'Z'
        )
        .join('');
      body.push(
        `<path d="${path}" fill="url(#hatch)" fill-rule="evenodd" stroke="#111" stroke-width="0.35"/>`
      );
    } else {
      if (isDetail)
        body.push(
          `<defs><clipPath id="detail-clip"><rect x="${n(ox)}" y="${n(oy)}" width="${n(width * scale)}" height="${n(height * scale)}"/></clipPath></defs><g clip-path="url(#detail-clip)">`
        );
      for (const hidden of [true, false]) {
        if (hidden && (!options.hiddenLines || options.assembly || view.name === 'iso')) continue;
        const paths = view.lines
          .filter((l) => l.hidden === hidden)
          .map((l) => {
            const a = point(l.a),
              b = point(l.b);
            return `M${n(a[0])} ${n(a[1])}L${n(b[0])} ${n(b[1])}`;
          })
          .join('');
        body.push(
          `<path d="${paths}" fill="none" stroke="#111" stroke-width="${hidden ? 0.13 : 0.35}"${hidden ? ' stroke-dasharray="1.4 0.8"' : ''}/>`
        );
      }
      if (isDetail) {
        body.push('</g>');
        body.push(
          `<rect x="${n(ox)}" y="${n(oy)}" width="${n(width * scale)}" height="${n(height * scale)}" fill="none" stroke="#111" stroke-width="0.15" stroke-dasharray="2 1"/>`
        );
      }
    }
    body.push('</g>');
    const axes = { front: [0, 2], top: [0, 1], right: [1, 2], iso: [] };
    if (!isDetail && !isSection && view.name !== 'iso') {
      const primary = options.primaryView ?? 'front';
      const remaining = (['front', 'top', 'right'] as const).filter((v) => v !== primary);
      const dimensionAxes =
        view.name === primary
          ? axes[primary]
          : view.name === remaining[0]
            ? axes[view.name].filter((a) => !axes[primary].includes(a))
            : [];
      dimensions(
        ox,
        oy,
        width * scale,
        height * scale,
        width,
        height,
        dimensionAxes.includes(axes[view.name][0]),
        dimensionAxes.includes(axes[view.name][1])
      );
      if (!options.assembly) {
        line(ox - 2, oy + height * scale, ox + 4, oy + height * scale, '#111', 0.15);
        line(ox, oy + height * scale + 2, ox, oy + height * scale - 4, '#111', 0.15);
        text(ox + 2, oy + height * scale - 2, 'O', 2.5);
      }
      if (section && !options.assembly && axes[view.name].includes(section.axis)) {
        const coordinate = section.offset - (options.modelCenter?.[section.axis] ?? 0);
        const index = axes[view.name].indexOf(section.axis);
        const p = point(index === 0 ? [coordinate, view.max[1]] : [view.min[0], coordinate]);
        if (index === 0) {
          line(p[0], oy - 3, p[0], oy + height * scale + 3, '#111', 0.2, '4 1 0.5 1');
          text(p[0] + 2, oy - 4, 'A', 2.8);
          text(p[0] + 2, oy + height * scale + 4, 'A', 2.8);
        } else {
          line(ox - 3, p[1], ox + width * scale + 3, p[1], '#111', 0.2, '4 1 0.5 1');
          text(ox - 5, p[1] - 2, 'A', 2.8);
          text(ox + width * scale + 4, p[1] - 2, 'A', 2.8);
        }
      }
      if (detail?.view === view.name) {
        const size = view.max.map((v, i) => v - view.min[i]);
        const low = [detail.x, detail.y].map(
          (v, i) =>
            view.min[i] + Math.min(1 - detail.span, Math.max(0, v - detail.span / 2)) * size[i]
        );
        const p = point([low[0], low[1] + size[1] * detail.span]);
        body.push(
          `<rect x="${n(p[0])}" y="${n(p[1])}" width="${n(size[0] * detail.span * scale)}" height="${n(size[1] * detail.span * scale)}" fill="none" stroke="#111" stroke-width="0.2" stroke-dasharray="2 1"/>`
        );
        text(p[0] + 2, p[1] - 2, 'B', 3);
      }
    }
    text(
      296,
      35,
      options.assembly
        ? label('零件序号 / 配合说明', 'PARTS / MATING NOTES')
        : label('加工标注 · 统一基准', 'FEATURE NOTES · COMMON DATUM'),
      2.8
    );
    const annotations: Array<{ anchor: number[]; value: string; coordinate?: string }> = [];
    if (!isSection) {
      for (const c of options.callouts ?? []) {
        if (c.view !== view.name || (options.assembly && c.kind !== 'fit')) continue;
        const fullWidth = selected.max[0] - selected.min[0],
          fullHeight = selected.max[1] - selected.min[1];
        const p = [selected.min[0] + c.x * fullWidth, selected.min[1] + c.y * fullHeight];
        if (isDetail && p.some((value, i) => value < view.min[i] || value > view.max[i])) continue;
        for (const circle of c.hiddenCircles ?? []) {
          const p = [
            selected.min[0] + circle.center[0] * fullWidth,
            selected.min[1] + circle.center[1] * fullHeight,
          ];
          const [cx, cy] = point(p);
          body.push(
            `<circle data-hidden-feature="true" cx="${n(cx)}" cy="${n(cy)}" r="${n(circle.radius * scale)}" fill="none" stroke="#111" stroke-width="0.15" stroke-dasharray="1.4 0.8"${isDetail ? ' clip-path="url(#detail-clip)"' : ''}/>`
          );
        }
        for (const center of c.centers ?? []) {
          const projected = [
            selected.min[0] + center[0] * fullWidth,
            selected.min[1] + center[1] * fullHeight,
          ];
          if (projected.some((v, i) => v < view.min[i] || v > view.max[i])) continue;
          const [cx, cy] = point(projected);
          line(cx - 2, cy, cx + 2, cy, '#111', 0.13, '1.2 0.5');
          line(cx, cy - 2, cx, cy + 2, '#111', 0.13, '1.2 0.5');
        }
        annotations.push({
          anchor: point(p),
          value: c.text,
          coordinate: options.assembly
            ? undefined
            : `${label('基准 O：', 'Datum O: ')}${'XYZ'[axes[view.name][0]]} ${dim(c.x * fullWidth)} / ${'XYZ'[axes[view.name][1]]} ${dim(c.y * fullHeight)} mm`,
        });
      }
      for (const entry of (options.bom ?? []).slice(0, 8)) {
        const p = entry.center.map((v, i) => v - (options.modelCenter?.[i] ?? 0));
        const projected =
          view.name === 'iso'
            ? [(p[0] - p[1]) * Math.SQRT1_2, (-p[0] - p[1] + 2 * p[2]) / Math.sqrt(6)]
            : axes[view.name].map((a) => p[a]);
        annotations.push({
          anchor: point(projected),
          value: `${entry.number}. ${entry.row?.partNumber || label('未关联 BOM', 'BOM unassigned')} · ${entry.row?.name || label('零件', 'Part')}`,
          coordinate: `${label('数量', 'QTY')} ${entry.row?.quantity ?? 1} · ${entry.row?.material || label('材料待确认', 'Material TBC')}`,
        });
      }
    }
    annotations.sort((a, b) => a.anchor[1] - b.anchor[1] || a.anchor[0] - b.anchor[0]);
    annotations.forEach((entry, i) => {
      const y = 48 + i * (options.bom?.length ? 18 : 48);
      const [ax, ay] = entry.anchor;
      // A dedicated right-hand rail keeps leaders clear of the outside dimension lanes.
      body.push(
        `<path data-leader="true" d="M${n(ax)} ${n(ay)}L285 ${n(y + 1)}H292" fill="none" stroke="#111" stroke-width="0.18" marker-start="url(#arrow)"/>`
      );
      wrapped(296, y, entry.value, 107, options.bom?.length ? 3 : 10, 2.7);
      if (entry.coordinate) {
        const rows = entry.value
          .split('\n')
          .reduce(
            (sum, row) =>
              sum +
              Math.max(
                1,
                Math.ceil(
                  Array.from(row).reduce(
                    (weight, c) => weight + (c.charCodeAt(0) > 255 ? 2 : 1),
                    0
                  ) /
                    (107 / (2.7 * 0.55))
                )
              ),
            0
          );
        wrapped(296, y + Math.min(40, rows * 4 + 2), entry.coordinate, 107, 1, 2.2);
      }
      if (options.bom?.length) line(296, y + 15, 403, y + 15, '#111', 0.13);
    });
    if (!annotations.length) {
      const explanation = isSection
        ? `${'XYZ'[section.axis]} = ${dim(section.offset)} mm\n${label('仅表示切平面轮廓。阴影为材料区域，空白为孔腔。', 'Cut-plane contours only. Hatching marks material; voids remain clear.')}`
        : isDetail
          ? label(
              'B 区域独立放大。裁剪边界不作零件尺寸标注；见原视图 B 框。',
              'Region B enlarged independently. Crop boundaries are not part dimensions; see B on the parent view.'
            )
          : options.assembly
            ? label(
                '关联实体与 BOM 后显示零件序号。这里只填写配合说明，加工要求填写在零件页。',
                'Map solids to BOM rows for part numbers. Enter mating notes here and machining requirements on part sheets.'
              )
            : label(
                '引线填写孔数量、孔径、间距、分布及配合。坐标由本视图左下基准 O 起算；不生成封闭尺寸链。',
                'Use leaders for hole count, diameter, pitch, pattern and fit. Coordinates start at lower-left datum O; no closed dimension chains.'
              );
      wrapped(296, 49, explanation, 107, 14, 2.8);
      if (options.sectionError && !isDetail)
        wrapped(
          296,
          116,
          label('断面未生成：', 'Section unavailable: ') + options.sectionError,
          107,
          12,
          2.5
        );
    }
    text(
      23,
      200,
      isDetail
        ? label(
            '局部图比例单独标示 · 坐标仍从原视图基准 O 起算',
            'Independent detail scale · Coordinates refer to parent datum O'
          )
        : label(
            '每页独立比例 · 打印请使用实际尺寸 / 100%',
            'Independent sheet scale · Print at actual size / 100%'
          ),
      2.5
    );
  }
  const pending = label('待确认', 'TBC');
  const material =
    options.bomStatus === 'unconfirmed'
      ? label('材料未确认', 'Material unconfirmed')
      : options.manufacturing.material || label('材料未确认', 'Material unconfirmed');
  text(17, 206, label('技术要求：', 'TECHNICAL REQUIREMENTS:'), 3);
  const requirements = options.assembly
    ? [
        label('加工尺寸与材料：见各零件图', 'Machining dimensions and materials: see part sheets'),
        label('零件序号：与 BOM 关联实体对应', 'Part numbers: mapped to solids in BOM'),
        label('配合：见装配引线说明', 'Fits: see assembly leaders'),
      ]
    : [
        label('材料：', 'Material: ') + material,
        label('表面处理 / 粗糙度：', 'Finish / roughness: ') +
          (options.manufacturing.finish || pending),
        label('公差与标准：', 'Tolerances: ') + (options.manufacturing.tolerance || pending),
        label('制造工艺：', 'Process: ') + options.manufacturing.process.toUpperCase(),
      ];
  requirements.forEach((value, i) => wrapped(17, 212 + i * 8, `${i + 1}. ${value}`, 145, 2, 2.5));
  wrapped(
    17,
    244,
    [
      options.bomStatus === 'confirmed' && options.materialRow
        ? `${label('BOM 规格：', 'BOM specification: ')}${options.materialRow.specification ?? options.materialRow.name}\n${label('BOM 用量 / 行总重：', 'BOM stock quantity / row total mass: ')}${options.materialRow.quantity} ${options.materialRow.unit ?? 'pcs'} / ${options.materialRow.weightKg == null ? pending : `${options.materialRow.weightKg} kg`}\n${label('完整物料明细见图册物料清单。', 'See the material schedule for full stock details.')}`
        : '',
      options.notes || label('补充要求：未填写', 'Additional requirements: not specified'),
    ]
      .filter(Boolean)
      .join('\n'),
    145,
    9,
    2.5
  );
  wrapped(
    17,
    281,
    label(
      '自动尺寸为网格测量与圆柱拟合；螺纹、配合及公差需核定。断面非展开图。',
      'Automatic dimensions use mesh measurements and cylinder fits. Verify threads, fits and tolerances. Section is not a flat pattern.'
    ),
    145,
    2,
    2.1
  );
  // Revision, material, drawing identity and manual sign-off follow the reference hierarchy.
  rect(170, 213, 240, 74);
  for (const y of [222, 230, 242, 254, 265, 276]) line(170, y, 410, y);
  for (const x of [189, 210, 302, 340, 378]) line(x, 213, x, 230);
  const revisionCells = [
    [170, 19, options.revision, 'REV'],
    [189, 21, '—', 'REF'],
    [210, 92, options.changeDescription || '—', 'DESCRIPTION'],
    [302, 38, options.drawnBy || '—', 'DWN.BY'],
    [340, 38, options.checkedBy || '—', 'CHK.BY'],
    [378, 32, options.drawnDate || '—', 'DATE'],
  ] as const;
  for (const [x, w, value, heading] of revisionCells) {
    wrapped(x + 2, 218, value, w - 4, 1, 2.4);
    text(x + w / 2, 227, heading, 2.3, 'middle');
  }
  for (const x of [230, 300]) line(x, 230, x, 254);
  const cell = (x: number, y: number, width: number, heading: string, value: string) => {
    text(x + 2, y + 3.5, heading, 2);
    wrapped(x + 2, y + 9, value, width - 4, 1, 2.6);
  };
  cell(
    170,
    230,
    60,
    label('图纸尺寸 / 页码', 'SIZE / SHEET'),
    `A3 / ${options.sheetNumber ?? 1} of ${options.sheetCount ?? 1}`
  );
  cell(
    230,
    230,
    70,
    label('数量 / 比例', 'QUANTITY / SCALE'),
    `${options.quantity || pending} / ${scaleLabel(scale)}`
  );
  cell(
    300,
    230,
    110,
    label('材料', 'MATERIAL'),
    options.bomStatus === 'unconfirmed'
      ? material
      : options.assembly
        ? label('见已确认物料清单 / 零件图', 'SEE MATERIAL SCHEDULE / PARTS')
        : material
  );
  cell(
    170,
    242,
    60,
    label('投影法 / 单位', 'PROJECTION / UNITS'),
    label('正投影 / mm', 'Orthographic / mm')
  );
  cell(230, 242, 70, label('图号 / 零件号', 'DRAWING / PART NO.'), options.partNumber || '—');
  cell(
    300,
    242,
    110,
    label('名称', options.assembly ? 'ASSEMBLY NAME' : 'PART NAME'),
    options.title || label('未命名零件', 'Untitled part')
  );
  line(300, 254, 300, 287);
  for (const x of [191, 248, 262]) line(x, 254, x, 287);
  const signoffs = [
    [254, label('设计', 'DRAWN'), options.drawnBy, options.drawnDate],
    [265, label('审核', 'CHECK'), options.checkedBy, options.checkedDate],
    [276, label('批准', 'APPR.'), options.approvedBy, options.approvedDate],
  ] as const;
  for (const [y, heading, person, date] of signoffs) {
    text(172, y + 7, heading, 2.4);
    wrapped(193, y + 7, person || '—', 53, 1, 2.6);
    text(250, y + 7, label('日期', 'DATE'), 2);
    wrapped(264, y + 7, date || '—', 34, 1, 2.4);
  }
  cell(
    300,
    254,
    110,
    label('表面处理 / 粗糙度', 'FINISH / ROUGHNESS'),
    options.assembly
      ? label('见零件图', 'SEE PART SHEETS')
      : options.manufacturing.finish || pending
  );
  text(
    355,
    272.5,
    label('工程审核稿 · 待工厂确认', 'ENGINEERING REVIEW · NOT RELEASED'),
    2.4,
    'middle'
  );
  text(355, 283.5, 'INNOSTUDIO', 5, 'middle');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="420mm" height="297mm" viewBox="0 0 420 297"><defs><marker id="arrow" markerWidth="2" markerHeight="2" refX="0" refY="1" orient="auto-start-reverse" markerUnits="userSpaceOnUse"><path d="M2 0L0 1L2 2Z" fill="#111"/></marker><pattern id="hatch" width="2" height="2" patternUnits="userSpaceOnUse"><path d="M-1 1L1 -1M0 2L2 0M1 3L3 1" stroke="#111" stroke-width="0.13"/></pattern></defs><rect width="420" height="297" fill="white"/><g font-family="Arial, 'Noto Sans CJK SC', 'PingFang SC', 'Microsoft YaHei', sans-serif">${body.join('')}</g></svg>`;
}
