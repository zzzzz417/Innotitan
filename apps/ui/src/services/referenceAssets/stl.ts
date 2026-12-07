import {
  finiteNumber,
  requireUnit,
  singleMeshScene,
  sourceText,
  triangleBudget,
  type ReferenceAssetInput,
} from './types';

export function parseReferenceStl(input: ReferenceAssetInput) {
  const scale = requireUnit(input.unit),
    bytes = input.bytes;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = bytes.length >= 84 ? view.getUint32(80, true) : 0;
  let positions: Float64Array;
  const warnings: string[] = [];
  if (bytes.length >= 84 && bytes.length === 84 + count * 50) {
    triangleBudget(count);
    positions = new Float64Array(count * 9);
    let attributes = false;
    for (let i = 0; i < count; i++) {
      for (let v = 0; v < 9; v++)
        positions[i * 9 + v] = view.getFloat32(84 + i * 50 + 12 + v * 4, true) * scale;
      attributes ||= view.getUint16(84 + i * 50 + 48, true) !== 0;
    }
    if (attributes)
      warnings.push('Non-standard STL facet attributes/colors are retained in the original only.');
  } else {
    const text = sourceText(bytes),
      result: number[] = [];
    let facet = false,
      loop = false,
      vertexCount = 0,
      solid = false,
      solids = 0;
    for (const line of text.split(/\r?\n/)) {
      const [keyword, ...values] = line.trim().split(/\s+/);
      if (!keyword) continue;
      if (keyword === 'solid' && !solid && !facet) {
        solid = true;
        solids++;
      } else if (keyword === 'endsolid' && solid && !facet) solid = false;
      else if (
        keyword === 'facet' &&
        values[0] === 'normal' &&
        values.length === 4 &&
        solid &&
        !facet
      ) {
        values.slice(1).forEach(finiteNumber);
        facet = true;
        vertexCount = 0;
      } else if (keyword === 'outer' && values[0] === 'loop' && facet && !loop && vertexCount === 0)
        loop = true;
      else if (keyword === 'vertex' && loop && values.length === 3 && vertexCount < 3) {
        for (const value of values) result.push(finiteNumber(value) * scale);
        vertexCount++;
        triangleBudget(result.length / 9);
      } else if (keyword === 'endloop' && loop && vertexCount === 3) loop = false;
      else if (keyword === 'endfacet' && facet && !loop && vertexCount === 3) facet = false;
      else throw new Error('Malformed ASCII STL / STL 文本结构无效');
    }
    if (solid || facet || loop || !solids || !result.length)
      throw new Error('Incomplete or empty STL / STL 不完整或为空');
    positions = new Float64Array(result);
  }
  return singleMeshScene(
    {
      id: 'mesh0',
      name: input.name,
      positions,
      indices: Uint32Array.from({ length: positions.length / 3 }, (_, i) => i),
    },
    input.unit!,
    warnings
  );
}
