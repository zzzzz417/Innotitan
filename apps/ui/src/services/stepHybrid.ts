/**
 * Hybrid exact STEP: subtrees the CAD kernel cannot replay (text, minkowski,
 * non-uniform scale, curved hulls, kernel failures, ...) are rendered by
 * OpenSCAD and substituted as polyhedron/polygon nodes. Everything else keeps
 * analytic CAD surfaces, and color() wrappers keep their AP214 styles.
 */
import { ExactStepError, type CsgNode, type CsgValue } from './stepCsg';
import { stepNodeIssues } from './stepPreflight';
import { parseOffWithColors } from './offTo3mf';

/** Renders evaluated CSG source; returns OFF text for 3D, SVG text for 2D, '' for empty geometry. */
export type StepSubtreeRenderer = (source: string, dimension: '2d' | '3d') => Promise<string>;

export interface StepExportReport {
  /** Operation names whose 3D subtrees were embedded as faceted mesh regions. */
  meshed: string[];
  /** Operation names whose 2D subtrees were replaced by OpenSCAD's polygon outline (still planar CAD faces). */
  outlined: string[];
}

/** Larger islands make the CAD kernel slower than a fully faceted export. */
const MAX_MESH_TRIANGLES = 60_000;

function serializeValue(value: CsgValue): string {
  if (value === null) return 'undef';
  if (Array.isArray(value)) return `[${value.map(serializeValue).join(', ')}]`;
  if (typeof value === 'string') return JSON.stringify(value);
  return String(value);
}

function serializeNode(node: CsgNode, indent: string): string {
  const args = Object.entries(node.args)
    .map(([key, value]) =>
      /^\$\d+$/.test(key) ? serializeValue(value) : `${key} = ${serializeValue(value)}`
    )
    .join(', ');
  const head = `${indent}${node.modifier}${node.name}(${args})`;
  if (!node.children.length) return `${head};`;
  const body = node.children.map((child) => serializeNode(child, `${indent}\t`)).join('\n');
  return `${head} {\n${body}\n${indent}}`;
}

/** Inverse of parseStepCsg; the output is valid OpenSCAD source. */
export function serializeStepCsg(nodes: CsgNode[]): string {
  return nodes.map((node) => serializeNode(node, '')).join('\n') + '\n';
}

const PLANAR = new Set(['square', 'circle', 'polygon', 'text', 'projection', 'offset', 'import']);
const SOLID = new Set([
  'cube',
  'sphere',
  'cylinder',
  'polyhedron',
  'linear_extrude',
  'rotate_extrude',
  'surface',
  'roof',
]);

export function inferStepDimension(node: CsgNode): '2d' | '3d' | null {
  if (node.name === 'import' && typeof node.args.file === 'string')
    return /\.(dxf|svg)$/i.test(node.args.file) ? '2d' : '3d';
  if (PLANAR.has(node.name)) return node.name === 'import' ? null : '2d';
  if (SOLID.has(node.name)) return '3d';
  for (const child of node.children) {
    if (/[%*]/.test(child.modifier)) continue;
    const dimension = inferStepDimension(child);
    if (dimension) return dimension;
  }
  return null;
}

function subtreeColors(node: CsgNode): CsgValue[] {
  const found = new Map<string, CsgValue>();
  const visit = (current: CsgNode) => {
    if (/[%*]/.test(current.modifier)) return;
    const value = current.name === 'color' ? (current.args.c ?? current.args.$0) : undefined;
    if (Array.isArray(value) && value.slice(0, 3).some((v) => v !== -1))
      found.set(JSON.stringify(value), value);
    current.children.forEach(visit);
  };
  visit(node);
  return [...found.values()];
}

function offToPolyhedron(off: string): CsgNode {
  const { vertices, colorGroups } = parseOffWithColors(off);
  const faces: CsgValue[] = [];
  for (const group of colorGroups)
    for (const [a, b, c] of group.triangles) {
      const [pa, pb, pc] = [vertices[a], vertices[b], vertices[c]];
      if (!pa || !pb || !pc) continue;
      const u = pb.map((v, i) => v - pa[i]),
        w = pc.map((v, i) => v - pa[i]);
      const area = Math.hypot(
        u[1] * w[2] - u[2] * w[1],
        u[2] * w[0] - u[0] * w[2],
        u[0] * w[1] - u[1] * w[0]
      );
      // OFF faces are counter-clockwise from outside; polyhedron() expects clockwise.
      if (area > 1e-12) faces.push([c, b, a]);
    }
  if (faces.length > MAX_MESH_TRIANGLES)
    throw new ExactStepError(
      `A fallback mesh region has ${faces.length} triangles; use faceted STEP for this model.`
    );
  return {
    name: 'polyhedron',
    args: { points: vertices, faces, convexity: 1 },
    children: [],
    modifier: '',
  };
}

function svgToPolygon(svg: string): CsgNode {
  const points: CsgValue[] = [];
  const paths: CsgValue[] = [];
  for (const [, data] of svg.matchAll(/<path[^>]*\sd="([^"]*)"/g)) {
    let path: number[] = [];
    const flush = () => {
      if (path.length >= 3) paths.push(path);
      path = [];
    };
    for (const [, command, x, y] of data.matchAll(
      /([MLZz])\s*(?:([-+\d.eE]+)\s*,\s*([-+\d.eE]+))?/g
    )) {
      if (command === 'M') flush();
      if (command === 'Z' || command === 'z') {
        flush();
        continue;
      }
      // OpenSCAD writes SVG with an inverted Y axis.
      path.push(points.length);
      points.push([Number(x), -Number(y)]);
    }
    flush();
  }
  return { name: 'polygon', args: { points, paths, convexity: 1 }, children: [], modifier: '' };
}

const replacements = new WeakSet<CsgNode>();

async function meshNode(
  node: CsgNode,
  render: StepSubtreeRenderer,
  report: StepExportReport
): Promise<CsgNode> {
  const source = serializeStepCsg([{ ...node, modifier: node.modifier.replace(/[!#]/g, '') }]);
  const inferred = inferStepDimension(node);
  let dimension: '2d' | '3d' = inferred ?? '3d';
  let output = await render(source, dimension);
  if (!output.trim() && !inferred) {
    dimension = '2d';
    output = await render(source, dimension);
  }
  (dimension === '3d' ? report.meshed : report.outlined).push(node.name);
  let replacement: CsgNode = output.trim()
    ? dimension === '3d'
      ? offToPolyhedron(output)
      : svgToPolygon(output)
    : { name: 'group', args: {}, children: [], modifier: '' };
  replacements.add(replacement);
  const colors = subtreeColors(node);
  if (colors.length === 1) {
    replacement = { name: 'color', args: { c: colors[0] }, children: [replacement], modifier: '' };
    replacements.add(replacement);
  }
  return replacement;
}

/** Replace every statically unsupported subtree (outermost first) with its rendered mesh. */
export async function meshUnsupportedStepNodes(
  nodes: CsgNode[],
  render: StepSubtreeRenderer,
  report: StepExportReport
): Promise<CsgNode[]> {
  return Promise.all(
    nodes.map(async (node) => {
      if (/[%*]/.test(node.modifier) || replacements.has(node)) return node;
      if (stepNodeIssues(node).length) return meshNode(node, render, report);
      const children = await meshUnsupportedStepNodes(node.children, render, report);
      return children.every((child, i) => child === node.children[i])
        ? node
        : { ...node, children };
    })
  );
}

/**
 * Replace the node at a kernel-failure path. A failing fallback mesh escalates
 * to its parent. Returns null when no such subtree remains, or when meshing it
 * would collapse several source colors into one.
 */
export async function meshStepNodeAt(
  nodes: CsgNode[],
  path: number[],
  render: StepSubtreeRenderer,
  report: StepExportReport
): Promise<CsgNode[] | null> {
  const chain: CsgNode[] = [];
  let level = nodes;
  for (const index of path) {
    const node = level[index];
    if (!node) return null;
    chain.push(node);
    level = node.children;
  }
  let depth = chain.length - 1;
  while (depth >= 0 && replacements.has(chain[depth])) depth--;
  if (depth < 0 || subtreeColors(chain[depth]).length > 1) return null;
  const replaceAt = (list: CsgNode[], level: number): CsgNode[] =>
    list.map((node, index) => {
      if (index !== path[level]) return node;
      if (level === depth) return replacementNode!;
      return { ...node, children: replaceAt(node.children, level + 1) };
    });
  const replacementNode = await meshNode(chain[depth], render, report);
  return replaceAt(nodes, 0);
}
