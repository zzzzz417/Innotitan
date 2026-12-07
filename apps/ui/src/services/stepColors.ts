import { getOC, type AnyShape, type Face } from 'replicad';
import type { TopoDS_Shape, NCollection_List_TopoDS_Shape } from 'replicad-opencascadejs';
import { ExactStepError, type CsgValue } from './stepCsg';

export type StepColor = [number, number, number, number];
type ColoredFace = { face: Face; color: StepColor };
const colors = new WeakMap<AnyShape, ColoredFace[]>();
export const DEFAULT_STEP_COLOR: StepColor = [0.8, 0.8, 0.8, 1];

export function readStepColor(value: CsgValue | undefined): StepColor | null {
  if (!Array.isArray(value) || (value.length !== 3 && value.length !== 4))
    throw new ExactStepError('Expected an evaluated RGB or RGBA color in STEP CSG.');
  if (value.slice(0, 3).every((v) => v === -1)) return null; // OpenSCAD's unset color sentinel.
  if (value.some((v) => typeof v !== 'number' || !Number.isFinite(v)))
    throw new ExactStepError('Expected finite STEP color components.');
  return [...value.slice(0, 3), value[3] ?? 1].map((v) =>
    Math.max(0, Math.min(1, v as number))
  ) as StepColor;
}

export function paintStepShape(shape: AnyShape, color: StepColor): void {
  colors.set(
    shape,
    shape.faces.map((face) => ({ face, color }))
  );
}
export function stepFaceColors(shape: AnyShape): ColoredFace[] {
  return colors.get(shape) ?? [];
}
export function uniformStepColor(shape: AnyShape): StepColor | null {
  const entries = stepFaceColors(shape);
  if (!entries.length || entries.length !== shape.faces.length) return null;
  const first = entries[0].color;
  return entries.every(({ color }) => color.every((v, i) => v === first[i])) ? first : null;
}
export function copyUniformStepColor(source: AnyShape, target: AnyShape): AnyShape {
  const color = uniformStepColor(source);
  if (color) paintStepShape(target, color);
  return target;
}

interface History {
  Modified(shape: TopoDS_Shape): NCollection_List_TopoDS_Shape;
  Generated?(shape: TopoDS_Shape): NCollection_List_TopoDS_Shape;
}

/** Use kernel provenance, never face indices or nearest-face guesses. */
export function transferStepColors(
  sources: AnyShape[],
  target: AnyShape,
  history: History,
  cut = false
): AnyShape {
  if (sources.every((source) => !stepFaceColors(source).length)) return target;
  const common = uniformStepColor(sources[0]);
  if (
    common &&
    (cut ||
      sources.every((source) => {
        const color = uniformStepColor(source);
        return color && color.every((v, i) => v === common[i]);
      }))
  ) {
    paintStepShape(target, common);
    return target;
  }
  const oc = getOC();
  const faces = target.faces;
  const assigned = new Map<Face, StepColor>();
  const baseColor = uniformStepColor(sources[0]);
  for (const [index, source] of sources.entries()) {
    // Cutters are tools, not visible material. New cut faces inherit the base material.
    const entries =
      cut && index > 0
        ? source.faces.map((face) => ({ face, color: baseColor ?? DEFAULT_STEP_COLOR }))
        : source.faces.map((face) => ({
            face,
            color:
              stepFaceColors(source).find((entry) => entry.face.wrapped.IsSame(face.wrapped))
                ?.color ?? DEFAULT_STEP_COLOR,
          }));
    for (const { face, color } of entries) {
      const apply = (candidate: TopoDS_Shape) => {
        for (const output of faces)
          if (!assigned.has(output) && output.wrapped.IsSame(candidate))
            assigned.set(output, color);
      };
      apply(face.wrapped);
      for (const method of ['Modified', 'Generated'] as const) {
        if (!history[method]) continue;
        const borrowed = history[method]!(face.wrapped);
        const list = new oc.NCollection_List_TopoDS_Shape(borrowed);
        try {
          while (!list.IsEmpty()) {
            const item = list.First();
            apply(item);
            item.delete();
            list.RemoveFirst();
          }
        } finally {
          list.delete();
          borrowed.delete();
        }
      }
    }
  }
  colors.set(
    target,
    [...assigned].map(([face, color]) => ({ face, color }))
  );
  return target;
}
