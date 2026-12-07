import type { ProjectedView } from './drawingProjection';

function dimensions(views: ProjectedView[]) {
  const front = views.find((v) => v.name === 'front')!;
  const top = views.find((v) => v.name === 'top')!;
  return [front.max[0] - front.min[0], top.max[1] - top.min[1], front.max[1] - front.min[1]];
}

/** Space for three aligned views plus labels and outside dimension lanes, in A3 millimetres. */
export function drawingOverviewFit(views: ProjectedView[]) {
  const [x, y, z] = dimensions(views);
  return Math.min(330 / Math.max(x + y, 1e-9), 116 / Math.max(y + z, 1e-9));
}

/** Third-angle overview: top above front, right beside front, all at the same physical scale. */
export function makeDrawingOverview(views: ProjectedView[], scale: number, locale: 'zh' | 'en') {
  const [x, y, z] = dimensions(views);
  const width = (x + y) * scale + 30,
    height = (y + z) * scale + 26;
  const left = 30 + (360 - width) / 2,
    upper = 48 + (142 - height) / 2;
  const frontY = upper + y * scale + 26;
  const n = (v: number) => Number(v.toFixed(4));
  const dim = (v: number) => Number(v.toFixed(3));
  const body: string[] = [];
  const text = (px: number, py: number, value: string, size = 3, anchor = 'start') =>
    body.push(
      `<text x="${n(px)}" y="${n(py)}" font-size="${size}" text-anchor="${anchor}" fill="#111">${value}</text>`
    );
  const line = (ax: number, ay: number, bx: number, by: number) =>
    body.push(
      `<path d="M${n(ax)} ${n(ay)}L${n(bx)} ${n(by)}" fill="none" stroke="#111" stroke-width="0.13"/>`
    );
  text(23, 35, locale === 'en' ? 'MODEL · THREE-VIEW OVERVIEW' : '模型 · 三视图汇总', 3.5);
  text(400, 35, scale >= 1 ? `${dim(scale)}:1` : `1:${dim(1 / scale)}`, 3, 'end');
  const placements = [
    { name: 'top', label: locale === 'en' ? 'TOP / XY' : '俯视 / XY', ox: left, oy: upper },
    { name: 'front', label: locale === 'en' ? 'FRONT / XZ' : '正视 / XZ', ox: left, oy: frontY },
    {
      name: 'right',
      label: locale === 'en' ? 'RIGHT / YZ' : '右视 / YZ',
      ox: left + x * scale + 30,
      oy: frontY,
    },
  ];
  for (const { name, label, ox, oy } of placements) {
    const view = views.find((v) => v.name === name)!;
    text(ox, oy - 5, label);
    const point = (p: number[]) =>
      `${n(ox + (p[0] - view.min[0]) * scale)} ${n(oy + (view.max[1] - p[1]) * scale)}`;
    const paths = view.lines
      .filter((l) => !l.hidden)
      .map((l) => `M${point(l.a)}L${point(l.b)}`)
      .join('');
    body.push(
      `<g data-overview-view="${name}" data-scale="${scale}" data-origin-x="${n(ox)}" data-origin-y="${n(oy)}"><path d="${paths}" fill="none" stroke="#111" stroke-width="0.3"/></g>`
    );
  }
  const bottom = frontY + z * scale;
  line(left, bottom + 1, left, bottom + 11);
  line(left + x * scale, bottom + 1, left + x * scale, bottom + 11);
  body.push(
    `<path data-overall-axis="X" d="M${n(left)} ${n(bottom + 8)}H${n(left + x * scale)}" fill="none" stroke="#111" stroke-width="0.15" marker-start="url(#arrow)" marker-end="url(#arrow)"/>`
  );
  text(left + (x * scale) / 2, bottom + 7, `${dim(x)}`, 2.8, 'middle');
  const vertical = (
    ax: number,
    ay: number,
    length: number,
    model: number,
    axis: string,
    direction: number
  ) => {
    line(ax + direction, ay, ax + direction * 11, ay);
    line(ax + direction, ay + length, ax + direction * 11, ay + length);
    const dx = ax + direction * 8,
      tx = dx - 2,
      ty = ay + length / 2;
    body.push(
      `<path data-overall-axis="${axis}" d="M${n(dx)} ${n(ay)}V${n(ay + length)}" fill="none" stroke="#111" stroke-width="0.15" marker-start="url(#arrow)" marker-end="url(#arrow)"/><text x="${n(tx)}" y="${n(ty)}" transform="rotate(-90 ${n(tx)} ${n(ty)})" text-anchor="middle" font-size="2.8" fill="#111">${dim(model)}</text>`
    );
  };
  vertical(left + x * scale, upper, y * scale, y, 'Y', 1);
  vertical(left, frontY, z * scale, z, 'Z', -1);
  text(
    23,
    201,
    locale === 'en'
      ? 'Third-angle arrangement · Shared scale · Overall dimensions only; machining dimensions on following sheets.'
      : '第三角排列 · 三视图统一比例 · 首页仅标总体尺寸，加工尺寸见后续零件页',
    2.5
  );
  return body.join('');
}
