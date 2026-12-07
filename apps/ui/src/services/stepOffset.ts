import { cast, getOC, iterTopo, makeFace, Wire, type AnyShape } from 'replicad';
import { ExactStepError } from './stepCsg';

type BooleanOperation = (a: AnyShape, b: AnyShape, mode: string) => AnyShape;

/** Offset complete planar regions; rebuild all returned loops using even/odd fill. */
export function offsetStepProfile(
  profile: AnyShape,
  distance: number,
  rounded: boolean,
  boolean: BooleanOperation
): AnyShape | null {
  if (Array.from(iterTopo(profile.wrapped, 'solid')).length)
    throw new ExactStepError('offset requires a 2D profile.');
  const bounds = profile.boundingBox.bounds;
  if (Math.abs(bounds[0][2]) > 1e-6 || Math.abs(bounds[1][2]) > 1e-6)
    throw new ExactStepError('offset requires a profile on the XY plane.');
  if (distance === 0) return profile;
  let result: AnyShape | null = null;
  for (const face of profile.faces) {
    if (face.geomType !== 'PLANE') throw new ExactStepError('offset requires planar faces.');
    const outer = makeFace(face.clone().outerWire());
    let region = offsetFilledFace(outer, distance, rounded, boolean);
    outer.delete();
    // Offset holes separately and subtract them afterwards. Feeding a shrinking
    // annulus directly to OCCT can fail when its expanded hole meets the rim.
    for (const wire of face.innerWires()) {
      if (!region || !region.faces.length) break;
      const hole = makeFace(wire);
      const expandedHole = offsetFilledFace(hole, -distance, rounded, boolean);
      hole.delete();
      wire.delete();
      if (expandedHole) region = boolean(region, expandedHole, 'difference');
    }
    if (region && region.faces.length) result = result ? boolean(result, region, 'union') : region;
  }
  return result;
}

function offsetFilledFace(
  face: import('replicad').Face,
  distance: number,
  rounded: boolean,
  boolean: BooleanOperation
): AnyShape | null {
  const oc = getOC();
  const box = face.boundingBox.bounds;
  // An erosion wider than either enclosing slab cannot contain any points.
  if (distance < 0 && Math.min(box[1][0] - box[0][0], box[1][1] - box[0][1]) < -2 * distance - 1e-6)
    return null;
  const op = new oc.BRepOffsetAPI_MakeOffset(
    face.wrapped,
    rounded ? oc.GeomAbs_JoinType.GeomAbs_Arc : oc.GeomAbs_JoinType.GeomAbs_Intersection,
    false
  );
  try {
    op.Perform(distance, 0);
    if (!op.IsDone()) throw new ExactStepError('The CAD kernel could not resolve this offset.');
    const raw = op.Shape();
    if (raw.IsNull()) return null;
    const output = cast(raw);
    let region: AnyShape | null = null;
    try {
      for (const rawWire of iterTopo(output.wrapped, 'wire')) {
        const wire = new Wire(rawWire);
        const loop = makeFace(wire);
        wire.delete();
        // XOR keeps holes and disconnected outer loops without trusting their order.
        region = region
          ? boolean(
              boolean(region, loop, 'union'),
              boolean(region, loop, 'intersection'),
              'difference'
            )
          : loop;
      }
    } finally {
      output.delete();
    }
    return region;
  } catch (error) {
    if (error instanceof ExactStepError) throw error;
    throw new ExactStepError(
      `CAD offset (${rounded ? 'r' : 'delta'}=${distance}) could not resolve this profile. Check for degenerate or intersecting boundaries, or use mesh compatibility.`
    );
  } finally {
    op.delete();
  }
}
