import type { DrawingDraft } from './draft';
import { projectDrawingViews, type ProjectedView, type ViewName } from './drawingProjection';
import { makeSection, type SectionDrawing } from './exports';
import { drawingViewLayout, makeDrawingSheet, type DrawingSheetOptions } from './drawingSheet';
import type { Axis, BomRow, ProductionMesh } from './types';
import { makeDrawingMaterialSheets } from './drawingBom';
import {
  detectDrawingFeatures,
  featureDrawingCallouts,
  type CylindricalFeature,
} from './drawingFeatures';

export type OrthographicView = Exclude<ViewName, 'iso'>;
export type DrawingCallout = NonNullable<DrawingDraft['callouts']>[number] & {
  automatic?: boolean;
  centers?: number[][];
  hiddenCircles?: Array<{ center: number[]; radius: number }>;
};
export type DrawingDetail = NonNullable<DrawingDraft['details']>[number];
export interface DrawingSubject {
  body: number;
  views: ProjectedView[];
  center: number[];
  section: SectionDrawing | null;
  sectionError?: string;
  features?: CylindricalFeature[];
}
export interface DrawingProjectionBook {
  geometryKey: string;
  subjects: DrawingSubject[];
}
export interface DrawingPage {
  id: string;
  title: string;
  body: number;
  view: ViewName;
  kind: 'assembly' | 'part' | 'section' | 'detail' | 'materials' | 'overview';
  svg: string;
  options: DrawingSheetOptions;
}

/** Bound authored coordinates and BOM mappings to geometry, across ordinary reloads. */
export function drawingGeometryKey(mesh: ProductionMesh): string {
  let hash = 2166136261;
  for (const values of [mesh.positions, mesh.triangles]) {
    for (const value of values) {
      const str = `${value},`;
      for (let i = 0; i < str.length; i++) hash = Math.imul(hash ^ str.charCodeAt(i), 16777619);
    }
  }
  return `${mesh.positions.length}:${mesh.triangles.length}:${hash >>> 0}`;
}

/** Runs in the cancellable projection Worker, including per-part sections. */
export function projectDrawingBook(input: {
  mesh: ProductionMesh;
  bodies: ProductionMesh[];
  axis: Axis;
  ratio: number;
}): DrawingProjectionBook {
  const parts = input.bodies.length ? input.bodies : [input.mesh];
  const subjects = (parts.length > 1 ? [input.mesh, ...parts] : parts).map((mesh, i) => {
    let section: SectionDrawing | null = null;
    let sectionError: string | undefined;
    try {
      section = makeSection(
        mesh,
        input.axis,
        mesh.min[input.axis] + (mesh.max[input.axis] - mesh.min[input.axis]) * input.ratio
      );
    } catch (error) {
      sectionError = error instanceof Error ? error.message : String(error);
    }
    return {
      body: parts.length > 1 ? i - 1 : i,
      views: projectDrawingViews(mesh),
      features: parts.length > 1 && i === 0 ? [] : detectDrawingFeatures(mesh),
      center: mesh.min.map((v, a) => (v + mesh.max[a]) / 2),
      section,
      sectionError,
    };
  });
  return { geometryKey: drawingGeometryKey(input.mesh), subjects };
}

/** Favor a broad, visible face. The maker can override this geometric heuristic. */
export function choosePrimaryView(views: ProjectedView[]): OrthographicView {
  return [...views]
    .filter((v) => v.name !== 'iso')
    .sort((a, b) => {
      const score = (v: ProjectedView) => {
        const area = (v.max[0] - v.min[0]) * (v.max[1] - v.min[1]);
        const length = (hidden: boolean) =>
          v.lines
            .filter((l) => l.hidden === hidden)
            .reduce((sum, l) => sum + Math.hypot(l.b[0] - l.a[0], l.b[1] - l.a[1]), 0);
        return area * (0.5 + length(false) / Math.max(length(false) + length(true), 1e-9));
      };
      return score(b) - score(a);
    })[0].name as OrthographicView;
}

/** Move crossing or crowded leaders onto another sheet instead of shrinking their text. */
export function batchDrawingCallouts(
  view: ProjectedView,
  callouts: DrawingCallout[]
): DrawingCallout[][] {
  const layout = drawingViewLayout(view);
  const anchor = (c: DrawingCallout) => [
    layout.x + c.x * layout.width * layout.scale,
    layout.y + (1 - c.y) * layout.height * layout.scale,
  ];
  const cross = (a: number[], b: number[], c: number[]) =>
    (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  const intersects = (a: number[], b: number[], c: number[], d: number[]) =>
    cross(a, b, c) * cross(a, b, d) < 0 && cross(c, d, a) * cross(c, d, b) < 0;
  const batches: DrawingCallout[][] = [[]];
  const sorted = [...callouts].sort(
    (a, b) => anchor(a)[1] - anchor(b)[1] || anchor(a)[0] - anchor(b)[0]
  );
  for (const callout of sorted) {
    let batch = batches[batches.length - 1];
    const a = anchor(callout),
      end = [285, 49 + batch.length * 48];
    if (
      batch.length === 3 ||
      batch.some((previous, i) => {
        const b = anchor(previous);
        return (
          Math.hypot(a[0] - b[0], a[1] - b[1]) < 3 || intersects(a, end, b, [285, 49 + i * 48])
        );
      })
    ) {
      batch = [];
      batches.push(batch);
    }
    batch.push(callout);
  }
  return batches;
}

export function makeDrawingBook(
  projection: DrawingProjectionBook,
  draft: DrawingDraft,
  options: DrawingSheetOptions,
  rows: BomRow[]
): DrawingPage[] {
  const en = options.locale === 'en';
  const bound = draft.geometryKey === projection.geometryKey;
  const callouts = bound ? (draft.callouts ?? []) : [];
  const mappings = bound ? (draft.partMappings ?? {}) : {};
  const pages: DrawingPage[] = [];
  const names = {
    front: en ? 'Front / XZ' : '正视 / XZ',
    top: en ? 'Top / XY' : '俯视 / XY',
    right: en ? 'Right / YZ' : '右视 / YZ',
    iso: en ? 'Isometric' : '等轴测',
  };
  const parts = projection.subjects.filter((s) => s.body >= 0);
  const assembly = projection.subjects.some((s) => s.body === -1);
  const materialRows = options.bomStatus === 'unconfirmed' ? [] : rows;
  const rowFor = (body: number) => materialRows.find((row) => row.id === mappings[String(body)]);
  for (const subject of projection.subjects) {
    const row = rowFor(subject.body);
    const isAssembly = subject.body === -1;
    const primary =
      draft.primaryView && draft.primaryView !== 'auto'
        ? draft.primaryView
        : choosePrimaryView(subject.views);
    const title = isAssembly
      ? en
        ? 'Assembly'
        : '装配图'
      : row?.name || (!assembly && options.title) || `${en ? 'Part' : '零件'} ${subject.body + 1}`;
    const partNumber = isAssembly
      ? `${options.partNumber || 'DRAWING'}-ASM`
      : row?.partNumber ||
        (assembly ? `${options.partNumber || 'P'}-${subject.body + 1}` : options.partNumber);
    const base: DrawingSheetOptions = {
      ...options,
      title: isAssembly && options.title ? `${options.title} · ${title}` : title,
      partNumber,
      quantity: isAssembly
        ? options.quantity
        : row && !row.category
          ? String(row.quantity)
          : assembly
            ? '1'
            : options.quantity,
      revision: row?.revision || options.revision,
      materialRow: options.bomStatus === 'confirmed' ? row : undefined,
      manufacturing: row
        ? {
            ...options.manufacturing,
            material: row.category
              ? `${row.category} · ${row.material}`
                  .split(' · ')
                  .filter((value, i, all) => all.indexOf(value) === i)
                  .join(' · ')
              : row.material,
            tolerance: row.tolerance,
            finish: row.finish,
          }
        : options.bomStatus === 'unconfirmed' ||
            (assembly && !isAssembly) ||
            options.bomStatus === 'confirmed'
          ? { ...options.manufacturing, material: '', tolerance: '', finish: '' }
          : options.manufacturing,
      modelCenter: subject.center,
      assembly: isAssembly,
      primaryView: primary,
      callouts: [
        ...(!isAssembly && draft.autoFeatures !== false
          ? featureDrawingCallouts(
              subject.features ?? [],
              subject.views,
              subject.center,
              subject.body,
              en
            )
          : []),
        ...callouts.filter((c) => c.body === subject.body && (!isAssembly || c.kind === 'fit')),
      ],
      detail: bound ? draft.details?.find((d) => d.body === subject.body) : undefined,
      bom: isAssembly
        ? parts.map((part) => ({
            number: part.body + 1,
            row: rowFor(part.body),
            center: part.center,
          }))
        : undefined,
      sectionError: subject.sectionError,
      notes: isAssembly
        ? en
          ? 'Machining requirements are on individual part sheets. Verify all mating notes before assembly.'
          : '加工要求见各零件图。组装前核对全部配合说明。'
        : options.notes,
    };
    const add = (
      view: ViewName,
      kind: Exclude<DrawingPage['kind'], 'materials' | 'overview'>,
      suffix: string
    ) => {
      pages.push({
        id: `${subject.body}-${kind}-${view}`,
        title: `${title} · ${suffix}`,
        body: subject.body,
        view,
        kind,
        svg: '',
        options: { ...base, view, pageKind: kind },
      });
    };
    // Assembly has only overall dimensions, fit callouts and numbered parts. Machining is separate.
    for (const view of isAssembly
      ? ([
          primary,
          (['front', 'top', 'right'] as const).find((v) => v !== primary)!,
          'iso',
        ] as ViewName[])
      : [primary, ...(['front', 'top', 'right'] as const).filter((v) => v !== primary)]) {
      add(
        view,
        isAssembly ? 'assembly' : 'part',
        `${view === primary ? (en ? 'Primary · ' : '主视图 · ') : ''}${names[view]}`
      );
    }
    if (!isAssembly) {
      if (subject.section) add(primary, 'section', en ? 'Section A–A' : '断面 A–A');
      if (base.detail) add(base.detail.view, 'detail', en ? 'Detail B' : '局部放大 B');
    }
  }
  // BOM overflow receives dedicated continuation sheets; nothing is silently omitted.
  const overview = pages.find((p) => p.body === -1)!;
  if (overview)
    for (let start = 8; start < parts.length; start += 8) {
      pages.push({
        ...overview,
        id: `bom-${start}`,
        title: en ? 'Assembly · BOM continued' : '装配图 · BOM 续表',
        options: {
          ...overview.options,
          bom: overview.options.bom?.slice(start, start + 8),
          callouts: [],
        },
      });
    }
  const expanded = pages.flatMap((page) => {
    let notes = (page.options.callouts ?? []).filter((c) => c.view === page.view);
    if (page.kind === 'section') return [page];
    const chunks: DrawingPage[] = [];
    if (page.body === -1) chunks.push({ ...page, options: { ...page.options, callouts: [] } });
    const subject = projection.subjects.find((s) => s.body === page.body)!;
    let view = subject.views.find((v) => v.name === page.view)!;
    const originals = new Map(notes.map((c) => [c.id, c]));
    if (page.kind === 'detail' && page.options.detail) {
      const detail = page.options.detail;
      const low = [detail.x, detail.y].map((v) =>
        Math.min(1 - detail.span, Math.max(0, v - detail.span / 2))
      );
      const size = view.max.map((v, i) => v - view.min[i]);
      notes = notes
        .map((callout) => {
          const center = callout.automatic
            ? callout.centers?.find(
                ([x, y]) =>
                  x >= low[0] &&
                  x <= low[0] + detail.span &&
                  y >= low[1] &&
                  y <= low[1] + detail.span
              )
            : undefined;
          if (!center) return callout;
          const anchored = { ...callout, x: center[0], y: center[1] };
          originals.set(callout.id, anchored);
          return anchored;
        })
        .filter(
          (c) =>
            c.x >= low[0] &&
            c.x <= low[0] + detail.span &&
            c.y >= low[1] &&
            c.y <= low[1] + detail.span
        )
        .map((c) => ({ ...c, x: (c.x - low[0]) / detail.span, y: (c.y - low[1]) / detail.span }));
      const min = view.min.map((v, i) => v + low[i] * size[i]);
      view = { ...view, min, max: min.map((v, i) => v + size[i] * detail.span) };
    }
    batchDrawingCallouts(view, notes).forEach((batch, index) => {
      const callouts = batch.map((c) => originals.get(c.id)!);
      if (!callouts.length && chunks.length) return;
      chunks.push({
        ...page,
        id: chunks.length ? `${page.id}-notes-${index}` : page.id,
        title: chunks.length
          ? `${page.title} · ${en ? 'Notes' : '引线续页'} ${index + 1}`
          : page.title,
        options: { ...page.options, bom: undefined, callouts },
      });
    });
    return chunks;
  });
  // The complete model is first in the projection book, including all assembly bodies.
  if (expanded.length) {
    const first = expanded[0];
    expanded.unshift({
      ...first,
      id: 'model-overview',
      title: en ? 'Model · Three-view overview' : '模型 · 三视图汇总',
      view: 'front',
      kind: 'overview',
      options: {
        ...first.options,
        pageKind: 'overview',
        view: 'front',
        callouts: [],
        detail: undefined,
        bom: undefined,
      },
    });
  }
  const materials =
    options.bomStatus === 'confirmed' ? makeDrawingMaterialSheets(rows, options) : [];
  const count = expanded.length + materials.length;
  return [
    ...expanded.map((page, i) => {
      const subject = projection.subjects.find((s) => s.body === page.body)!;
      const numbered = { ...page.options, sheetNumber: i + 1, sheetCount: count };
      return {
        ...page,
        options: numbered,
        svg: makeDrawingSheet(subject.views, subject.section, numbered),
      };
    }),
    ...materials.map(
      (render, i): DrawingPage => ({
        id: `materials-${i + 1}`,
        title: `${en ? 'Confirmed material schedule' : '已确认物料清单'} ${i + 1}`,
        body: -2,
        view: 'front',
        kind: 'materials',
        options: { ...options, sheetNumber: expanded.length + i + 1, sheetCount: count },
        svg: render(expanded.length + i + 1, count),
      })
    ),
  ];
}
