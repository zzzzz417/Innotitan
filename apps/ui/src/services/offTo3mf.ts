/**
 * OFF → 3MF converter with per-face color support.
 *
 * Pipeline:
 *   1. parseOffWithColors() – parse OFF text, group faces by RGBA color
 *   2. build3mfXml()      – generate 3MF XML with <basematerials> colors
 *   3. zipSync()          – pack into OPC ZIP container (.3mf)
 *
 * OFF format from OpenSCAD preserves `color()` per-face RGBA data,
 * which is then mapped to 3MF basematerials for multi-color printing.
 */

import { strToU8, zipSync } from 'fflate';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const MODEL_REL_TYPE = 'http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel';
const MODEL_CONTENT_TYPE = 'application/vnd.ms-package.3dmanufacturing-3dmodel+xml';
const RELATIONSHIP_CONTENT_TYPE = 'application/vnd.openxmlformats-package.relationships+xml';
const BASE_MATERIALS_ID = 1;

/** Default gray used when a face has no color data (matches OpenSCAD's default). */
const DEFAULT_COLOR: Rgba = [200, 200, 200, 255];

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

type Rgba = [number, number, number, number];

export interface OffColorGroup {
  key: string; // "r,g,b,a"
  rgba: Rgba;
  /** Triangulated faces: each entry is [v1, v2, v3] (indices into the global vertex array). */
  triangles: Array<[number, number, number]>;
}

export interface OffData {
  vertices: Array<[number, number, number]>;
  colorGroups: OffColorGroup[];
}

// ---------------------------------------------------------------------------
// OFF parser
// ---------------------------------------------------------------------------

/**
 * Parse an OFF file (text) and return vertices grouped by face color.
 *
 * Face line format (OpenSCAD colored OFF):
 *   <n> <idx0> <idx1> ... <idxN-1> [R G B A]
 *
 * After reading n vertex indices, any remaining 3–4 numeric tokens on the
 * same line are treated as RGBA color channels (0–255 integer range).
 */
export function parseOffWithColors(text: string): OffData {
  const lines = text.split('\n');
  let lineIdx = 0;

  let numVertices = 0;
  let numFaces = 0;
  while (lineIdx < lines.length) {
    const token = lines[lineIdx].trim();
    lineIdx++;
    if (token === '' || token.startsWith('#')) continue;

    const headerMatch = token.match(/^[0-9]*[A-Z]*OFF(?:\s+(.*))?$/i);
    const parts = (headerMatch ? (headerMatch[1] ?? '').trim() : token)
      .split(/\s+/)
      .filter(Boolean);

    if (headerMatch && parts.length === 0) {
      continue;
    }

    numVertices = parseInt(parts[0], 10) || 0;
    numFaces = parseInt(parts[1], 10) || 0;
    break;
  }

  // Parse vertices
  const vertices: Array<[number, number, number]> = [];
  while (lineIdx < lines.length && vertices.length < numVertices) {
    const token = lines[lineIdx].trim();
    lineIdx++;
    if (token === '' || token.startsWith('#')) continue;
    const parts = token.split(/\s+/).map(Number);
    // Handle both 3D (x y z) and 4D (x y z w) vertex formats
    const w = parts.length >= 4 ? parts[3] : 1;
    const invW = w !== 0 ? 1 / w : 1;
    vertices.push([parts[0] * invW || 0, parts[1] * invW || 0, parts[2] * invW || 0]);
  }

  // Parse faces and group by color
  const colorGroupMap = new Map<string, OffColorGroup>();

  for (let faceIdx = 0; faceIdx < numFaces && lineIdx < lines.length; lineIdx++) {
    const token = lines[lineIdx].trim();
    if (token === '' || token.startsWith('#')) continue;
    faceIdx++;

    const parts = token.split(/\s+/).map(Number);
    if (parts.length === 0) continue;

    const n = parts[0]; // number of vertices in this face
    if (n < 3 || parts.length < 1 + n) continue;

    // Read vertex indices
    const faceVertexIndices: number[] = [];
    for (let i = 1; i <= n; i++) {
      faceVertexIndices.push(parts[i]);
    }

    // Read optional color (3 or 4 extra values after vertex indices)
    const extraValues = parts.slice(1 + n);
    let rgba: Rgba;
    if (extraValues.length >= 4) {
      rgba = [extraValues[0], extraValues[1], extraValues[2], extraValues[3]];
    } else if (extraValues.length === 3) {
      rgba = [extraValues[0], extraValues[1], extraValues[2], 255];
    } else {
      rgba = [...DEFAULT_COLOR] as Rgba;
    }

    // Treat all-zero color as "no color" → use default gray
    if (rgba[0] === 0 && rgba[1] === 0 && rgba[2] === 0 && rgba[3] === 0) {
      rgba = [...DEFAULT_COLOR] as Rgba;
    }

    const key = `${rgba[0]},${rgba[1]},${rgba[2]},${rgba[3]}`;
    let group = colorGroupMap.get(key);
    if (!group) {
      group = { key, rgba, triangles: [] };
      colorGroupMap.set(key, group);
    }

    // Fan triangulation: (v0, v1, v2), (v0, v2, v3), ...
    for (let i = 1; i < faceVertexIndices.length - 1; i++) {
      group.triangles.push([faceVertexIndices[0], faceVertexIndices[i], faceVertexIndices[i + 1]]);
    }
  }

  return { vertices, colorGroups: Array.from(colorGroupMap.values()) };
}

// ---------------------------------------------------------------------------
// 3MF XML generation
// ---------------------------------------------------------------------------

function rgbaToHexDisplay(r: number, g: number, b: number): string {
  const toHex = (v: number) =>
    Math.max(0, Math.min(255, Math.round(v)))
      .toString(16)
      .padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/** Encode a string as UTF-8 bytes. */
function encodeUtf8(value: string): Uint8Array {
  return strToU8(value);
}

/**
 * Deduplicate vertices used by a set of triangles and return:
 *  - localVertices: deduplicated [x,y,z] array
 *  - localTriangles: re-indexed triangle array
 */
function compactVertices(
  globalVertices: Array<[number, number, number]>,
  triangles: Array<[number, number, number]>
): {
  localVertices: Array<[number, number, number]>;
  localTriangles: Array<[number, number, number]>;
} {
  const remap = new Map<number, number>();
  const localVertices: Array<[number, number, number]> = [];

  const getLocal = (globalIdx: number): number => {
    const cached = remap.get(globalIdx);
    if (cached !== undefined) return cached;
    const localIdx = localVertices.length;
    localVertices.push(globalVertices[globalIdx] ?? [0, 0, 0]);
    remap.set(globalIdx, localIdx);
    return localIdx;
  };

  const localTriangles = triangles.map(
    ([a, b, c]) => [getLocal(a), getLocal(b), getLocal(c)] as [number, number, number]
  );

  return { localVertices, localTriangles };
}

/**
 * Determine whether the given color groups contain any non-default colors.
 * If all groups are the default gray we skip basematerials entirely.
 */
function hasNonDefaultColors(colorGroups: OffColorGroup[]): boolean {
  const defaultKey = `${DEFAULT_COLOR[0]},${DEFAULT_COLOR[1]},${DEFAULT_COLOR[2]},${DEFAULT_COLOR[3]}`;
  return colorGroups.some((g) => g.key !== defaultKey);
}

/**
 * Build the full 3MF model XML string from parsed OFF data.
 *
 * Structure:
 *   <basematerials>  – one <base> per distinct color (skipped if only default gray)
 *   <object>         – one per color group, with pid/pindex pointing to basematerials
 *   <build>          – references all objects
 */
function build3mfXml(data: OffData): string {
  const { vertices, colorGroups } = data;
  const emitMaterials = hasNonDefaultColors(colorGroups);

  // --- basematerials block ---
  let materialsXml = '';
  if (emitMaterials) {
    const baseEntries = colorGroups
      .map((group, index) => {
        const [r, g, b] = group.rgba;
        const hex = rgbaToHexDisplay(r, g, b);
        return `      <base name="${escapeXml(`Color_${index}`)}" displaycolor="${hex}"/>`;
      })
      .join('\n');
    materialsXml = `    <basematerials id="${BASE_MATERIALS_ID}">\n${baseEntries}\n    </basematerials>\n`;
  }

  // --- objects: one per color group ---
  // Object IDs start at 2 (1 is reserved for basematerials resource)
  const objectXmlParts: string[] = [];
  const buildItemParts: string[] = [];

  colorGroups.forEach((group, groupIndex) => {
    const objectId = groupIndex + 2;
    const { localVertices, localTriangles } = compactVertices(vertices, group.triangles);

    const verticesXml = localVertices
      .map(([x, y, z]) => `        <vertex x="${x}" y="${y}" z="${z}"/>`)
      .join('\n');

    const trianglesXml = localTriangles
      .map(([a, b, c]) => `        <triangle v1="${a}" v2="${b}" v3="${c}"/>`)
      .join('\n');

    // pid/pindex: reference the basematerials color for this group
    const materialAttr = emitMaterials ? ` pid="${BASE_MATERIALS_ID}" pindex="${groupIndex}"` : '';

    objectXmlParts.push(
      `    <object id="${objectId}" type="model"${materialAttr}>\n` +
        `      <mesh>\n` +
        `        <vertices>\n${verticesXml}\n        </vertices>\n` +
        `        <triangles>\n${trianglesXml}\n        </triangles>\n` +
        `      </mesh>\n` +
        `    </object>`
    );

    buildItemParts.push(`    <item objectid="${objectId}"/>`);
  });

  const objectXml = objectXmlParts.join('\n');
  const buildXml = buildItemParts.join('\n');

  return (
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">\n` +
    `  <metadata name="Title">OpenSCAD Model</metadata>\n` +
    `  <metadata name="Application">OpenSCAD Studio</metadata>\n` +
    `  <resources>\n` +
    `${materialsXml}` +
    `${objectXml}\n` +
    `  </resources>\n` +
    `  <build>\n${buildXml}\n  </build>\n` +
    `</model>`
  );
}

// ---------------------------------------------------------------------------
// OPC container helpers
// ---------------------------------------------------------------------------

function buildContentTypesXml(): string {
  return (
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">\n` +
    `  <Default Extension="rels" ContentType="${RELATIONSHIP_CONTENT_TYPE}"/>\n` +
    `  <Default Extension="model" ContentType="${MODEL_CONTENT_TYPE}"/>\n` +
    `</Types>`
  );
}

function buildRelationshipsXml(): string {
  return (
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">\n` +
    `  <Relationship Target="/3D/3dmodel.model" Id="rel0" Type="${MODEL_REL_TYPE}"/>\n` +
    `</Relationships>`
  );
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Convert OFF text (from OpenSCAD render output) to a 3MF ZIP byte array.
 *
 * Preserves per-face color data from OpenSCAD `color()` statements,
 * splitting the model into one 3MF object per distinct color — enabling
 * multi-color printing in slicers like Bambu Studio / PrusaSlicer.
 */
export function convertOffTo3mf(offText: string): Uint8Array {
  const data = parseOffWithColors(offText);

  if (data.colorGroups.length === 0) {
    throw new Error('OFF export did not contain any faces for 3MF conversion');
  }

  const modelXml = build3mfXml(data);

  return zipSync(
    {
      '[Content_Types].xml': encodeUtf8(buildContentTypesXml()),
      '_rels/.rels': encodeUtf8(buildRelationshipsXml()),
      '3D/3dmodel.model': encodeUtf8(modelXml),
    },
    { level: 1 } // fast compression
  );
}
