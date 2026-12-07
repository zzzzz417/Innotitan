import { strFromU8, zipSync } from 'fflate';

const MODEL_REL_TYPE = 'http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel';
const MODEL_CONTENT_TYPE = 'application/vnd.ms-package.3dmanufacturing-3dmodel+xml';
const RELATIONSHIP_CONTENT_TYPE = 'application/vnd.openxmlformats-package.relationships+xml';

/** Fixed resource ID for the single consolidated basematerials block. */
const BASE_MATERIALS_ID = 1;

interface AmfMaterial {
  id: number;
  name: string;
  color?: string;
}

interface AmfTriangle {
  v1: string;
  v2: string;
  v3: string;
  /** Material ID from volume-level or triangle-level materialid attribute. */
  materialId?: number;
}

interface AmfObject {
  id: number;
  /** Optional object-level color from metadata. */
  objectColor?: string;
  vertices: Array<{ x: string; y: string; z: string }>;
  triangles: AmfTriangle[];
}

function childElements(element: Element, localName: string): Element[] {
  return Array.from(element.children).filter((child) => child.localName === localName);
}

function firstChild(element: Element, localName: string): Element | null {
  return childElements(element, localName)[0] ?? null;
}

function childText(element: Element, localName: string, fallback = '0'): string {
  return firstChild(element, localName)?.textContent?.trim() || fallback;
}

function parsePositiveResourceId(value: string | null, fallback: number): number {
  if (!value) return fallback;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function colorChannelToHex(value: string | undefined, fallback: number): string {
  const parsed = value === undefined ? fallback : Number.parseFloat(value);
  const clamped = Math.max(0, Math.min(1, Number.isFinite(parsed) ? parsed : fallback));
  return Math.round(clamped * 255)
    .toString(16)
    .padStart(2, '0')
    .toUpperCase();
}

function parseColor(colorElement: Element | null): string | undefined {
  if (!colorElement) return undefined;

  const red = colorChannelToHex(firstChild(colorElement, 'r')?.textContent?.trim(), 1);
  const green = colorChannelToHex(firstChild(colorElement, 'g')?.textContent?.trim(), 1);
  const blue = colorChannelToHex(firstChild(colorElement, 'b')?.textContent?.trim(), 1);
  const alpha = colorChannelToHex(firstChild(colorElement, 'a')?.textContent?.trim(), 1);
  return `#${red}${green}${blue}${alpha}`;
}

/**
 * Parse a CSS-style color string (e.g. "#FF0000", "red") to #RRGGBBAA format.
 * Used as fallback when AMF metadata contains a color type string.
 */
function parseCssColor(value: string | null): string | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  // Already hex format
  if (/^#[0-9a-fA-F]{6,8}$/.test(trimmed)) {
    return trimmed.length === 7 ? `${trimmed}FF` : trimmed.toUpperCase();
  }
  // Named colors commonly used in OpenSCAD
  const namedColors: Record<string, string> = {
    red: '#FF0000FF',
    green: '#00FF00FF',
    blue: '#0000FFFF',
    yellow: '#FFFF00FF',
    cyan: '#00FFFFFF',
    magenta: '#FF00FFFF',
    white: '#FFFFFFFF',
    black: '#000000FF',
    orange: '#FFA500FF',
    purple: '#800080FF',
    pink: '#FFC0CBFF',
    brown: '#A52A2AFF',
    gray: '#808080FF',
    grey: '#808080FF',
  };
  return namedColors[trimmed.toLowerCase()];
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function encodeUtf8(value: string): Uint8Array {
  const bytes: number[] = [];
  for (const char of value) {
    const codePoint = char.codePointAt(0) ?? 0;
    if (codePoint <= 0x7f) {
      bytes.push(codePoint);
    } else if (codePoint <= 0x7ff) {
      bytes.push(0xc0 | (codePoint >> 6), 0x80 | (codePoint & 0x3f));
    } else if (codePoint <= 0xffff) {
      bytes.push(
        0xe0 | (codePoint >> 12),
        0x80 | ((codePoint >> 6) & 0x3f),
        0x80 | (codePoint & 0x3f)
      );
    } else {
      bytes.push(
        0xf0 | (codePoint >> 18),
        0x80 | ((codePoint >> 12) & 0x3f),
        0x80 | ((codePoint >> 6) & 0x3f),
        0x80 | (codePoint & 0x3f)
      );
    }
  }
  return new Uint8Array(bytes);
}

function normalizeUnit(value: string | null): string {
  switch ((value ?? 'millimeter').toLowerCase()) {
    case 'micron':
    case 'micrometer':
      return 'micron';
    case 'centimeter':
      return 'centimeter';
    case 'meter':
      return 'meter';
    case 'inch':
      return 'inch';
    case 'feet':
    case 'foot':
      return 'foot';
    case 'millimeter':
    default:
      return 'millimeter';
  }
}

function parseMaterials(root: Element): AmfMaterial[] {
  return childElements(root, 'material').map((materialElement, index) => {
    const id = parsePositiveResourceId(materialElement.getAttribute('id'), index + 1);
    const name =
      childElements(materialElement, 'metadata')
        .find((metadata) => metadata.getAttribute('type') === 'name')
        ?.textContent?.trim() || `material-${id}`;

    return {
      id,
      name,
      color: parseColor(firstChild(materialElement, 'color')),
    };
  });
}

/**
 * Extract color from object-level metadata (OpenSCAD sometimes emits color here).
 */
function parseObjectColor(objectElement: Element): string | undefined {
  const metadataElements = childElements(objectElement, 'metadata');
  for (const meta of metadataElements) {
    const type = meta.getAttribute('type');
    if (type === 'color' || type === 'displaycolor') {
      const parsed = parseCssColor(meta.textContent?.trim() ?? null);
      if (parsed) return parsed;
    }
  }
  // Also check for direct <color> child on the object (non-standard but possible)
  const directColor = parseColor(firstChild(objectElement, 'color'));
  if (directColor) return directColor;
  return undefined;
}

function parseObjects(root: Element): AmfObject[] {
  return childElements(root, 'object').map((objectElement, index) => {
    const id = parsePositiveResourceId(objectElement.getAttribute('id'), index + 1);
    const objectColor = parseObjectColor(objectElement);
    const mesh = firstChild(objectElement, 'mesh');
    const verticesElement = mesh ? firstChild(mesh, 'vertices') : null;
    const volumes = mesh ? childElements(mesh, 'volume') : [];

    const vertices = verticesElement
      ? childElements(verticesElement, 'vertex').map((vertexElement) => {
          const coordinates = firstChild(vertexElement, 'coordinates');
          return {
            x: coordinates ? childText(coordinates, 'x') : '0',
            y: coordinates ? childText(coordinates, 'y') : '0',
            z: coordinates ? childText(coordinates, 'z') : '0',
          };
        })
      : [];

    const triangles = volumes.flatMap((volumeElement) => {
      // Volume-level materialid (most common in OpenSCAD output)
      const volumeMaterialId = volumeElement.hasAttribute('materialid')
        ? parsePositiveResourceId(volumeElement.getAttribute('materialid'), 1)
        : undefined;

      return childElements(volumeElement, 'triangle').map((triangleElement) => {
        // Triangle-level materialid takes precedence over volume-level
        const triangleMaterialId = triangleElement.hasAttribute('materialid')
          ? parsePositiveResourceId(triangleElement.getAttribute('materialid'), 1)
          : undefined;

        return {
          v1: childText(triangleElement, 'v1'),
          v2: childText(triangleElement, 'v2'),
          v3: childText(triangleElement, 'v3'),
          materialId: triangleMaterialId ?? volumeMaterialId,
        };
      });
    });

    return { id, objectColor, vertices, triangles };
  });
}

/**
 * Build the 3MF model XML.
 *
 * Key design decisions:
 * - All materials are consolidated into a single <basematerials> block (more compatible).
 * - Triangles reference materials via pid (basematerials id) + p1 (index into <base> array).
 * - Objects with object-level color metadata but no material references get their own synthetic material.
 */
function buildModelXml(unit: string, materials: AmfMaterial[], objects: AmfObject[]): string {
  // Build a mapping from AMF material id → 3MF base index
  const amfIdToBaseIndex = new Map<number, number>();

  // Start with explicitly defined AMF materials
  const baseEntries: Array<{ name: string; color?: string }> = materials.map((m, i) => {
    amfIdToBaseIndex.set(m.id, i);
    return { name: m.name, color: m.color };
  });

  // For objects that have object-level color but no triangles with materialid,
  // create synthetic materials so colors are preserved.
  for (const obj of objects) {
    const hasAnyMaterialRef = obj.triangles.some((t) => t.materialId !== undefined);
    if (!hasAnyMaterialRef && obj.objectColor) {
      const syntheticIdx = baseEntries.length;
      baseEntries.push({ name: `object-${obj.id}-color`, color: obj.objectColor });
      // Mark all triangles in this object with a synthetic material id
      const syntheticAmfId = 10000 + obj.id; // won't collide with real AMF ids
      amfIdToBaseIndex.set(syntheticAmfId, syntheticIdx);
      for (const tri of obj.triangles) {
        tri.materialId = syntheticAmfId;
      }
    }
  }

  // Build single basematerials XML block
  let materialXml = '';
  if (baseEntries.length > 0) {
    const bases = baseEntries
      .map((entry) => {
        const colorAttribute = entry.color ? ` displaycolor="${entry.color}"` : '';
        return `      <base name="${escapeXml(entry.name)}"${colorAttribute}/>`;
      })
      .join('\n');
    materialXml = `    <basematerials id="${BASE_MATERIALS_ID}">\n${bases}\n    </basematerials>`;
  }

  // Build objects XML — triangles reference the single basematerials block
  const objectXml = objects
    .map((object) => {
      const vertices = object.vertices
        .map((vertex) => `        <vertex x="${vertex.x}" y="${vertex.y}" z="${vertex.z}"/>`)
        .join('\n');
      const triangles = object.triangles
        .map((triangle) => {
          let materialAttributes = '';
          if (triangle.materialId !== undefined) {
            const baseIndex = amfIdToBaseIndex.get(triangle.materialId);
            if (baseIndex !== undefined) {
              materialAttributes = ` pid="${BASE_MATERIALS_ID}" p1="${baseIndex}"`;
            }
          }
          return `        <triangle v1="${triangle.v1}" v2="${triangle.v2}" v3="${triangle.v3}"${materialAttributes}/>`;
        })
        .join('\n');

      return `    <object id="${object.id}" type="model">\n      <mesh>\n        <vertices>\n${vertices}\n        </vertices>\n        <triangles>\n${triangles}\n        </triangles>\n      </mesh>\n    </object>`;
    })
    .join('\n');

  const buildItems = objects.map((object) => `    <item objectid="${object.id}"/>`).join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<model unit="${unit}" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
  <resources>
${materialXml ? `${materialXml}\n` : ''}${objectXml}
  </resources>
  <build>
${buildItems}
  </build>
</model>`;
}

function buildContentTypesXml(): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="${RELATIONSHIP_CONTENT_TYPE}"/>
  <Default Extension="model" ContentType="${MODEL_CONTENT_TYPE}"/>
</Types>`;
}

function buildRelationshipsXml(): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Target="/3D/3dmodel.model" Id="rel0" Type="${MODEL_REL_TYPE}"/>
</Relationships>`;
}

export function convertAmfTo3mf(amfBytes: Uint8Array): Uint8Array {
  const amfXml = strFromU8(amfBytes);
  const document = new DOMParser().parseFromString(amfXml, 'application/xml');
  const parseError = document.getElementsByTagName('parsererror')[0];
  if (parseError) {
    throw new Error('AMF export could not be parsed for 3MF conversion');
  }

  const root = document.documentElement;
  if (!root || root.localName !== 'amf') {
    throw new Error('AMF export did not contain an AMF root element');
  }

  const objects = parseObjects(root);
  if (objects.length === 0) {
    throw new Error('AMF export did not contain any objects for 3MF conversion');
  }

  const modelXml = buildModelXml(
    normalizeUnit(root.getAttribute('unit')),
    parseMaterials(root),
    objects
  );

  return zipSync({
    '[Content_Types].xml': encodeUtf8(buildContentTypesXml()),
    '_rels/.rels': encodeUtf8(buildRelationshipsXml()),
    '3D/3dmodel.model': encodeUtf8(modelXml),
  });
}
