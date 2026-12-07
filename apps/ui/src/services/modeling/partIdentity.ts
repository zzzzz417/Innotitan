import { Matrix4, Vector3 } from 'three';
import { z } from 'zod';
import { parse } from '../../utils/formatter/parser';
import { modelingPartIdSchema, modelingDatumSchema, type ModelingBinding } from './contracts';
import { partSelectionIssue, isolateModelingParts, type ModelingPartIndex } from './partSelection';
import type { WorkbenchComponent } from '../componentWorkbench';
import type { ModelingAxis, ModelingPartRequest } from './partMeasurement';

const markerSchema = z.object({
  part_id: modelingPartIdSchema,
  datum: modelingDatumSchema.optional(),
});
export interface StableModelingPart {
  partId: string;
  occurrence: WorkbenchComponent;
  datum?: ModelingAxis;
  datumIssue?: string;
}
export interface ModelingPartIdentities {
  parts: StableModelingPart[];
  issues: string[];
}

/** Explicit comments bind to the next geometry statement, never to a nearby guessed name. */
export function identifyModelingParts(
  source: string,
  index: ModelingPartIndex
): ModelingPartIdentities {
  const tree = parse(source);
  if (!tree) throw new Error('Part annotation parser is not ready');
  const comments: Array<{ start: number; end: number; text: string }> = [];
  try {
    const nodes = [tree.rootNode];
    while (nodes.length) {
      const node = nodes.pop()!;
      if (node.type === 'comment')
        comments.push({ start: node.startIndex, end: node.endIndex, text: node.text });
      nodes.push(...node.namedChildren.filter((child) => child !== null));
    }
  } finally {
    tree.delete();
  }
  comments.sort((a, b) => a.end - b.end);
  const result: ModelingPartIdentities = { parts: [], issues: [] };
  const used = new Set<number>();
  for (const occurrence of index.components) {
    let lo = 0,
      hi = comments.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (comments[mid].end <= occurrence.start) lo = mid + 1;
      else hi = mid;
    }
    const comment = comments[lo - 1];
    if (!comment || source.slice(comment.end, occurrence.start).trim()) continue;
    const match = comment.text.match(/^\/\/\s*@studio\s+(\{[^\n]*\})\s*$/);
    if (!match || !/"part_id"\s*:/.test(match[1])) continue;
    used.add(comment.start);
    try {
      if (match[1].length > 4000) throw new Error('Part annotation exceeds 4000 characters');
      const marker = markerSchema.parse(JSON.parse(match[1]));
      const part: StableModelingPart = { partId: marker.part_id, occurrence };
      if (marker.datum) {
        const elements = occurrence.worldMatrix;
        if (
          !elements ||
          elements.length !== 16 ||
          !elements.every(Number.isFinite) ||
          [3, 7, 11].some((i) => Math.abs(elements[i]) > 1e-9) ||
          Math.abs(elements[15] - 1) > 1e-9
        )
          part.datumIssue = 'Part frame is unresolved / 部件坐标变换无法确定';
        else {
          const matrix = new Matrix4().fromArray(elements);
          if (Math.abs(matrix.determinant()) < 1e-12)
            part.datumIssue = 'Part frame is singular / 部件坐标变换奇异';
          else {
            const origin = new Vector3(...marker.datum.origin).applyMatrix4(matrix).toArray();
            const direction = new Vector3(...marker.datum.direction)
              .transformDirection(matrix)
              .toArray();
            const datum = modelingDatumSchema.safeParse({ origin, direction });
            if (datum.success) part.datum = datum.data;
            else part.datumIssue = 'Part datum is non-finite / 部件基准无有效数值';
          }
        }
      }
      result.parts.push(part);
    } catch {
      result.issues.push(`Invalid part annotation at source offset ${comment.start}`);
    }
  }
  for (const comment of comments) {
    if (/\/\/\s*@studio\s+\{.*"part_id"\s*:/.test(comment.text) && !used.has(comment.start))
      result.issues.push(
        `Part annotation is not immediately before indexed geometry at source offset ${comment.start}`
      );
  }
  return result;
}

export function resolveModelingBinding(
  source: string,
  index: ModelingPartIndex,
  identities: ModelingPartIdentities,
  binding: ModelingBinding
): ModelingPartRequest {
  if (identities.issues.length) throw new Error(identities.issues.join('; '));
  const selected = binding.partIds.map((id) => {
    const matches = identities.parts.filter((part) => part.partId === id);
    if (matches.length !== 1)
      throw new Error(
        `${id}: ${matches.length ? 'Ambiguous part ID' : 'Missing part ID'} / 无法唯一确定部件`
      );
    const issue = partSelectionIssue(matches[0].occurrence, index);
    if (issue) throw new Error(issue);
    return matches[0];
  });
  const part_ids = selected.map((part) => part.occurrence.id);
  // Includes parent/child overlap and invalid selectors; preflight without performing a render.
  isolateModelingParts(source, index, part_ids);
  const datum = selected.find((part) => part.partId === binding.datumPartId);
  if (binding.datumPartId && !datum?.datum)
    throw new Error(datum?.datumIssue ?? 'Missing part datum / 部件缺少量测基准');
  return { label: binding.requirementId, part_ids, ...(datum?.datum ? { axis: datum.datum } : {}) };
}
