/**
 * OFF → OBJ/MTL conversion with per-face material colors.
 *
 * OBJ stores face material assignments in the OBJ file and the actual colors
 * in a companion MTL file, so both artifacts must be saved together.
 */

import { strToU8 } from 'fflate';
import { parseOffWithColors } from './offTo3mf';

export interface ObjExportFiles {
  obj: Uint8Array;
  mtl: Uint8Array;
  mtlFilename: string;
}

function formatObjNumber(value: number): string {
  return Number.isFinite(value) ? String(value === 0 ? 0 : value) : '0';
}

function formatMtlChannel(value: number): string {
  const normalized = Number.isFinite(value) ? Math.max(0, Math.min(255, value)) / 255 : 1;
  return normalized.toFixed(6).replace(/0+$/, '').replace(/\.$/, '') || '0';
}

function safeMtlFilename(filename: string): string {
  const leaf = filename.replace(/\\/g, '/').split('/').pop() ?? '';
  const stem = [...leaf.replace(/\.mtl$/i, '')]
    .map((character) => {
      const code = character.charCodeAt(0);
      return /[<>:"/\\|?*#]/.test(character) ||
        character.trim() === '' ||
        code < 0x20 ||
        code === 0x7f
        ? '_'
        : character;
    })
    .join('')
    .replace(/[.]+$/g, '');
  return `${stem || 'model'}.mtl`;
}

/** Convert a color-bearing OpenSCAD OFF mesh into OBJ plus its MTL companion. */
export function convertOffToObj(offText: string, mtlFilename = 'model.mtl'): ObjExportFiles {
  const { vertices, colorGroups } = parseOffWithColors(offText);
  if (vertices.length === 0 || colorGroups.length === 0) {
    throw new Error('OFF export did not contain any faces for OBJ conversion');
  }

  const safeMaterialFilename = safeMtlFilename(mtlFilename);
  const objLines = ['# Exported from InnoCAD Studio', `mtllib ${safeMaterialFilename}`, 'o model'];
  for (const [x, y, z] of vertices) {
    objLines.push(`v ${formatObjNumber(x)} ${formatObjNumber(y)} ${formatObjNumber(z)}`);
  }

  const mtlLines = ['# Exported from InnoCAD Studio'];
  for (let groupIndex = 0; groupIndex < colorGroups.length; groupIndex += 1) {
    const group = colorGroups[groupIndex];
    if (!group) continue;
    const materialName = `material_${groupIndex + 1}`;
    const [red, green, blue, alpha] = group.rgba;
    mtlLines.push(
      `newmtl ${materialName}`,
      `Ka ${formatMtlChannel(red)} ${formatMtlChannel(green)} ${formatMtlChannel(blue)}`,
      `Kd ${formatMtlChannel(red)} ${formatMtlChannel(green)} ${formatMtlChannel(blue)}`,
      'Ks 0 0 0',
      `d ${formatMtlChannel(alpha)}`,
      'illum 1',
      ''
    );

    objLines.push(`usemtl ${materialName}`);
    for (const [a, b, c] of group.triangles) {
      if (
        a < 0 ||
        b < 0 ||
        c < 0 ||
        a >= vertices.length ||
        b >= vertices.length ||
        c >= vertices.length
      ) {
        throw new Error('OFF export contains a face that references a missing vertex');
      }
      objLines.push(`f ${a + 1} ${b + 1} ${c + 1}`);
    }
  }

  return {
    obj: strToU8(`${objLines.join('\n')}\n`),
    mtl: strToU8(`${mtlLines.join('\n')}\n`),
    mtlFilename: safeMaterialFilename,
  };
}
