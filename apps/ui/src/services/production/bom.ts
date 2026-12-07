import { z } from 'zod';
import { parseIncludes, parseImports } from '../../utils/includeParser';
import { normalizePath } from '../../utils/resolveWorkingDirDeps';
import type { BomRow } from './types';

export const MATERIAL_CATEGORIES = ['钢铁', '铝', '其他金属', '塑料', '木材', '其他'] as const;
export const bomProposalSchema = z.object({
  rows: z
    .array(
      z.object({
        category: z.enum(MATERIAL_CATEGORIES),
        specification: z.string().trim().min(1).max(500),
        quantity: z.number().positive().max(1e9),
        unit: z.string().trim().min(1).max(30),
        weightKg: z.number().nonnegative().max(1e12).nullable(),
        weightBasis: z.string().max(1500),
        sourceUrls: z.array(z.string().max(2000)).max(10),
      })
    )
    .min(1)
    .max(80),
  assumptions: z.string().max(2000),
});
export type BomProposal = z.infer<typeof bomProposalSchema>;
export type WeightSource = { title: string; url: string };

/** Stable across reloads, invalidated by any BOM edit or geometry change. */
export function bomConfirmationKey(rows: BomRow[], geometryKey: string): string {
  // Draft parsing rebuilds object key order; compare canonical field values instead.
  const value = JSON.stringify([
    rows.map((row) => [
      row.id,
      row.partNumber,
      row.name,
      row.quantity,
      row.material,
      row.process,
      row.revision,
      row.tolerance,
      row.finish,
      row.category ?? null,
      row.specification ?? null,
      row.unit ?? null,
      row.weightKg ?? null,
      row.weightBasis ?? '',
      (row.weightSources ?? []).map((source) => [source.title, source.url]),
    ]),
    geometryKey,
  ]);
  let a = 2166136261,
    b = 5381;
  for (let i = 0; i < value.length; i++) {
    a = Math.imul(a ^ value.charCodeAt(i), 16777619);
    b = Math.imul(b, 33) ^ value.charCodeAt(i);
  }
  return `${value.length}:${a >>> 0}:${b >>> 0}`;
}

export function safeWeightUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return ['http:', 'https:'].includes(parsed.protocol) && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}

/** Never merge distinct specifications or units, or treat unknown mass as zero. */
export function materialRows(proposal: BomProposal, sources: WeightSource[]): BomRow[] {
  const grouped = new Map<string, BomRow>();
  for (const item of bomProposalSchema.parse(proposal).rows) {
    const key = JSON.stringify([item.category, item.specification, item.unit]);
    const cited = [
      ...new Map(
        sources
          .filter((s) => item.sourceUrls.includes(s.url) && safeWeightUrl(s.url))
          .map((s) => [s.url, s])
      ).values(),
    ].slice(0, 10);
    const existing = grouped.get(key);
    if (existing) {
      existing.quantity += item.quantity;
      existing.weightKg =
        existing.weightKg == null || item.weightKg == null
          ? null
          : existing.weightKg + item.weightKg;
      existing.weightBasis = [...new Set([existing.weightBasis, item.weightBasis])]
        .filter(Boolean)
        .join('; ')
        .slice(0, 2000);
      existing.weightSources = [
        ...new Map([...(existing.weightSources ?? []), ...cited].map((s) => [s.url, s])).values(),
      ].slice(0, 10);
    } else {
      grouped.set(key, {
        id: crypto.randomUUID(),
        partNumber: `M-${String(grouped.size + 1).padStart(3, '0')}`,
        name: item.specification,
        material: item.category,
        category: item.category,
        specification: item.specification,
        quantity: item.quantity,
        unit: item.unit,
        weightKg: item.weightKg,
        weightBasis: item.weightBasis,
        weightSources: cited,
        process: '',
        revision: 'A',
        tolerance: '',
        finish: '',
      });
    }
  }
  return [...grouped.values()].sort(
    (a, b) =>
      MATERIAL_CATEGORIES.indexOf(a.category as (typeof MATERIAL_CATEGORIES)[number]) -
      MATERIAL_CATEGORIES.indexOf(b.category as (typeof MATERIAL_CATEGORIES)[number])
  );
}

export function bomWeightSummary(rows: BomRow[]) {
  const categories = new Map<string, { weightKg: number; unknown: number }>();
  for (const row of rows) {
    const key = row.category || row.material || '—';
    const group = categories.get(key) ?? { weightKg: 0, unknown: 0 };
    if (row.weightKg == null || !Number.isFinite(row.weightKg) || row.weightKg < 0) group.unknown++;
    else group.weightKg += row.weightKg;
    categories.set(key, group);
  }
  return [...categories].map(([category, value]) => ({ category, ...value }));
}

/** Only include this model and reachable textual dependencies, not other web projects. */
export function bomSourceContext(
  files: Record<string, { content: string }>,
  target: string | null
) {
  const source: Record<string, string> = {};
  const missing = new Set<string>();
  let remaining = 80000;
  let truncated = false;
  function visit(path: string) {
    if (path in source) return;
    const file = files[path];
    if (!file) {
      missing.add(path);
      return;
    }
    if (Object.keys(source).length >= 80 || remaining <= 0) {
      truncated = true;
      return;
    }
    const code = file.content.slice(0, remaining);
    truncated ||= code.length < file.content.length;
    remaining -= code.length;
    source[path] = code;
    const dir = path.includes('/') ? path.slice(0, path.lastIndexOf('/') + 1) : '';
    for (const ref of [...parseIncludes(code), ...parseImports(code)]) {
      const relative = normalizePath(dir + ref.path);
      const resolved = files[relative]
        ? relative
        : files[normalizePath(ref.path)]
          ? normalizePath(ref.path)
          : relative;
      if (/\.(scad|h)$/i.test(resolved)) visit(resolved);
      else missing.add(relative);
    }
  }
  if (target) visit(target);
  return { target, source, missing: [...missing], truncated };
}
