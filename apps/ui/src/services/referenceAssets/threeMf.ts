import { unzipSync } from 'fflate';
import { Color, Matrix4 } from 'three';
import { parseAssetXml, type AssetXmlNode } from './xml';
import {
  ASSET_LIMITS,
  NEUTRAL,
  finiteNumber,
  sourceText,
  triangleBudget,
  type ReferenceAssetInput,
  type ReferenceScene,
  type ReferenceInstance,
  type ReferenceMesh,
  type Rgba,
} from './types';

const CORE = 'http://schemas.microsoft.com/3dmanufacturing/core/2015/02';
const MATERIAL = 'http://schemas.microsoft.com/3dmanufacturing/material/2015/02';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const MODEL_REL = 'http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel';
const CONTENT_TYPES = 'http://schemas.openxmlformats.org/package/2006/content-types';
const MODEL_CONTENT = 'application/vnd.ms-package.3dmanufacturing-3dmodel+xml';
const units: Record<string, number> = {
  micron: 0.001,
  millimeter: 1,
  centimeter: 10,
  inch: 25.4,
  foot: 304.8,
  meter: 1000,
};
const children = (node: AssetXmlNode, name: string, uri = CORE) =>
  node.children.filter((n) => n.name === name && n.uri === uri);
const one = (node: AssetXmlNode, name: string) => {
  const matches = children(node, name);
  if (matches.length !== 1) throw new Error('3MF requires one ' + name);
  return matches[0];
};
function integer(value: string | undefined, min = 0) {
  const number = finiteNumber(value);
  if (!Number.isInteger(number) || number < min) throw new Error('Invalid 3MF integer');
  return number;
}
function hexColor(text: string | undefined): Rgba {
  if (!text || !/^#[a-f0-9]{6}([a-f0-9]{2})?$/i.test(text)) throw new Error('Invalid 3MF color');
  const color = new Color(text.slice(0, 7));
  return [color.r, color.g, color.b, text.length === 9 ? parseInt(text.slice(7), 16) / 255 : 1];
}
function transform(text: string | undefined, scale: number) {
  if (!text) return new Matrix4();
  const v = text.trim().split(/\s+/).map(finiteNumber);
  if (v.length !== 12) throw new Error('Invalid 3MF transform');
  const matrix = new Matrix4().set(
    v[0],
    v[3],
    v[6],
    v[9] * scale,
    v[1],
    v[4],
    v[7],
    v[10] * scale,
    v[2],
    v[5],
    v[8],
    v[11] * scale,
    0,
    0,
    0,
    1
  );
  if (Math.abs(matrix.determinant()) < 1e-15) throw new Error('Singular 3MF transform');
  return matrix;
}
function packagePath(name: string) {
  if (
    !name ||
    /[\\:]/.test(name) ||
    [...name].some((c) => c.charCodeAt(0) < 32) ||
    name
      .split('/')
      .some((p) => !p || ['.', '..', '__proto__', 'constructor', 'prototype'].includes(p))
  )
    throw new Error('Unsafe 3MF package path');
  return name;
}

export function parseReference3mf(input: ReferenceAssetInput): ReferenceScene {
  let total = 0,
    entries = 0;
  const paths = new Set<string>();
  const archive = unzipSync(input.bytes, {
    filter: (entry) => {
      if (
        ++entries > ASSET_LIMITS.archiveEntries ||
        (total += entry.originalSize) > ASSET_LIMITS.expandedBytes
      )
        throw new Error('3MF archive budget exceeded');
      const path = packagePath(entry.name.replace(/\/$/, ''));
      if (paths.has(path)) throw new Error('Duplicate 3MF package path');
      paths.add(path);
      return (
        !entry.name.endsWith('/') &&
        (path === '_rels/.rels' ||
          path === '[Content_Types].xml' ||
          path.toLowerCase().endsWith('.model'))
      );
    },
  });
  if (!archive['_rels/.rels']) throw new Error('3MF package relationships are missing');
  const relations = parseAssetXml(sourceText(archive['_rels/.rels']));
  if (relations.name !== 'Relationships' || relations.uri !== REL)
    throw new Error('Invalid 3MF relationships');
  const modelLinks = children(relations, 'Relationship', REL).filter(
    (n) => n.attrs.Type === MODEL_REL
  );
  if (modelLinks.length !== 1 || modelLinks[0].attrs.TargetMode === 'External')
    throw new Error('3MF requires one local model relationship');
  const modelPath = packagePath(
    decodeURIComponent(modelLinks[0].attrs.Target ?? '').replace(/^\//, '')
  );
  if (!archive[modelPath]) throw new Error('3MF model part is missing');
  if (!archive['[Content_Types].xml']) throw new Error('3MF content types are missing');
  const contentTypes = parseAssetXml(sourceText(archive['[Content_Types].xml']));
  if (contentTypes.name !== 'Types' || contentTypes.uri !== CONTENT_TYPES)
    throw new Error('Invalid 3MF content types');
  const overrides = children(contentTypes, 'Override', CONTENT_TYPES).filter(
    (node) => decodeURIComponent(node.attrs.PartName ?? '').replace(/^\//, '') === modelPath
  );
  const defaults = children(contentTypes, 'Default', CONTENT_TYPES).filter(
    (node) => node.attrs.Extension?.toLowerCase() === modelPath.split('.').pop()?.toLowerCase()
  );
  const selected = overrides.length ? overrides : defaults;
  if (selected.length !== 1 || selected[0].attrs.ContentType !== MODEL_CONTENT)
    throw new Error('3MF model has an invalid content type');
  const model = parseAssetXml(sourceText(archive[modelPath]));
  if (model.uri !== CORE || model.name !== 'model')
    throw new Error('Unsupported 3MF model namespace');
  const required = (model.attrs.requiredextensions ?? '')
    .split(/\s+/)
    .filter(Boolean)
    .map((prefix) => model.namespaces[prefix]);
  if (required.some((uri) => uri !== MATERIAL))
    throw new Error('Unsupported required 3MF extension / 3MF 含不支持的必需扩展');
  const sourceUnit = model.attrs.unit ?? 'millimeter',
    scale = units[sourceUnit];
  if (typeof scale !== 'number') throw new Error('Unknown 3MF source unit');
  const resources = one(model, 'resources'),
    build = one(model, 'build');
  const objects = new Map<number, AssetXmlNode>(),
    palettes = new Map<number, { colors: Rgba[]; base: boolean }>();
  const warnings = new Set<string>(),
    ids = new Set<number>();
  for (const resource of resources.children) {
    const id = integer(resource.attrs.id, 1);
    if (ids.has(id)) throw new Error('Duplicate 3MF resource id');
    ids.add(id);
    if (resource.uri === CORE && resource.name === 'object') objects.set(id, resource);
    else if (resource.uri === CORE && resource.name === 'basematerials') {
      palettes.set(id, {
        colors: children(resource, 'base').map((n) => hexColor(n.attrs.displaycolor)),
        base: true,
      });
    } else if (resource.uri === MATERIAL && resource.name === 'colorgroup') {
      palettes.set(id, {
        colors: children(resource, 'color', MATERIAL).map((n) => hexColor(n.attrs.color)),
        base: false,
      });
    } else {
      if (required.includes(resource.uri))
        throw new Error('Unsupported required 3MF resource: ' + resource.name);
      warnings.add(
        'Unsupported 3MF resource: ' + resource.name + '. Use of this resource cannot be displayed.'
      );
    }
    if (objects.size > ASSET_LIMITS.meshes || palettes.size > 512)
      throw new Error('Too many 3MF resources');
  }
  const meshes: ReferenceMesh[] = [],
    meshByObject = new Map<number, string>();
  let triangles = 0,
    vertexCount = 0;
  for (const [id, object] of objects) {
    const meshNodes = children(object, 'mesh'),
      componentNodes = children(object, 'components');
    if (meshNodes.length + componentNodes.length !== 1)
      throw new Error('3MF object needs one mesh or components');
    if (!meshNodes.length) continue;
    const vertices = one(meshNodes[0], 'vertices'),
      faces = one(meshNodes[0], 'triangles');
    const vertexNodes = children(vertices, 'vertex'),
      faceNodes = children(faces, 'triangle');
    vertexCount += vertexNodes.length;
    triangles += faceNodes.length;
    triangleBudget(triangles);
    if (vertexCount > ASSET_LIMITS.vertices) throw new Error('3MF vertex budget exceeded');
    const positions = new Float64Array(vertexNodes.length * 3),
      indices = new Uint32Array(faceNodes.length * 3),
      colors = new Float32Array(faceNodes.length * 12);
    vertexNodes.forEach((node, i) =>
      ['x', 'y', 'z'].forEach((axis, j) => {
        positions[i * 3 + j] = finiteNumber(node.attrs[axis]) * scale;
      })
    );
    faceNodes.forEach((node, i) => {
      const pid = node.attrs.pid ?? object.attrs.pid;
      const palette = pid === undefined ? null : palettes.get(integer(pid, 1));
      if (pid !== undefined && !palette)
        throw new Error('Missing or unsupported 3MF color/material resource');
      const p1 = node.attrs.p1 ?? object.attrs.pindex ?? (pid === undefined ? '0' : undefined);
      const propertyIndices = [p1, node.attrs.p2 ?? p1, node.attrs.p3 ?? p1];
      if (palette?.base && new Set(propertyIndices).size !== 1)
        throw new Error('3MF base materials cannot form gradients');
      for (let corner = 0; corner < 3; corner++) {
        const index = integer(node.attrs['v' + (corner + 1)]);
        if (index >= vertexNodes.length) throw new Error('Missing 3MF triangle vertex');
        indices[i * 3 + corner] = index;
        const color = palette ? palette.colors[integer(propertyIndices[corner])] : NEUTRAL;
        if (!color) throw new Error('Missing 3MF material/color index');
        colors.set(color, i * 12 + corner * 4);
      }
      if (new Set(indices.subarray(i * 3, i * 3 + 3)).size !== 3)
        throw new Error('3MF triangle vertex indices must be distinct');
    });
    const meshId = 'object-' + id;
    meshByObject.set(id, meshId);
    meshes.push({ id: meshId, name: object.attrs.name ?? meshId, positions, indices, colors });
  }
  const instances: ReferenceInstance[] = [];
  let expanded = 0,
    visits = 0;
  const visit = (id: number, matrix: Matrix4, ancestors: number[], path: string[]) => {
    if (++visits > 4096 || ancestors.length >= 32)
      throw new Error('3MF component graph exceeds budget');
    if (ancestors.includes(id)) throw new Error('Cyclic 3MF components');
    const object = objects.get(id);
    if (!object) throw new Error('Missing 3MF component object');
    const names = [...path, object.attrs.name ?? 'Object ' + id];
    const meshId = meshByObject.get(id);
    if (meshId) {
      expanded += meshes.find((m) => m.id === meshId)!.indices.length / 3;
      if (instances.length >= ASSET_LIMITS.instances || expanded > ASSET_LIMITS.renderedTriangles)
        throw new Error('3MF instance expansion exceeds budget');
      instances.push({
        id: 'i' + instances.length,
        meshId,
        name: names[names.length - 1],
        path: names,
        matrix: matrix.toArray(),
      });
    } else
      for (const component of children(one(object, 'components'), 'component')) {
        if (Object.keys(component.attrs).some((key) => key.includes(':') && key.endsWith(':path')))
          throw new Error('3MF cross-file components are not supported');
        visit(
          integer(component.attrs.objectid, 1),
          matrix.clone().multiply(transform(component.attrs.transform, scale)),
          [...ancestors, id],
          names
        );
      }
  };
  for (const item of children(build, 'item')) {
    if (Object.keys(item.attrs).some((key) => key.includes(':') && key.endsWith(':path')))
      throw new Error('3MF cross-file build items are not supported');
    visit(integer(item.attrs.objectid, 1), transform(item.attrs.transform, scale), [], []);
  }
  if (archive[modelPath] && paths.size > Object.keys(archive).length + 1)
    warnings.add(
      'Non-model package resources and slicer settings remain in the original 3MF only.'
    );
  return { meshes, instances, sourceUnit, unitBasis: 'file', warnings: [...warnings] };
}
