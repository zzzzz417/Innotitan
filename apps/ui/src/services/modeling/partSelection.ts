import { isParserReady } from '../../utils/formatter/parser';
import { parseModelSource } from './sourceParse';
import { parseWorkbenchComponents, type WorkbenchComponent } from '../componentWorkbench';
import { applyWorkbenchSelectionVisibility } from '../workbenchSelectionSource';
import { parseIncludes } from '../../utils/includeParser';
import { normalizePath } from '../../utils/resolveWorkingDirDeps';
import type { RenderOptions } from '../renderService';
import type { Node } from 'web-tree-sitter';

export interface ModelingPartIndex {
  components: WorkbenchComponent[];
  issues: string[];
}

/** Check external definitions too: an imported override of translate()/mirror() would fool the index. */
export function partDependencyIssues(source: string, options: RenderOptions): string[] {
  const files = { ...options.libraryFiles, ...options.auxiliaryFiles };
  const visited = new Set<string>();
  const pending = [{ source, path: options.inputPath ?? 'main.scad' }];
  let bytes = 0;
  while (pending.length) {
    const current = pending.pop()!;
    for (const directive of parseIncludes(current.source)) {
      const directory = current.path.includes('/')
        ? current.path.slice(0, current.path.lastIndexOf('/'))
        : '';
      const candidates = [
        ...new Set([
          normalizePath(`${directory}/${directive.path}`),
          normalizePath(directive.path),
        ]),
      ].filter((path) => Object.prototype.hasOwnProperty.call(files, path));
      if (!candidates.length)
        return [`Cannot inspect dependency ${directive.path}; part isolation is unverified`];
      if (candidates.some((path) => files[path] !== files[candidates[0]]))
        return [`Ambiguous dependency ${directive.path}; part isolation is unverified`];
      const path = candidates[0];
      if (visited.has(path)) continue;
      visited.add(path);
      bytes += files[path].length;
      if (visited.size > 200 || bytes > 8 * 1024 * 1024)
        return ['Part dependency analysis exceeded its budget'];
      const tree = parseModelSource(files[path]);
      if (!tree) return [`Cannot parse dependency ${path}`];
      try {
        if (tree.rootNode.hasError) return [`Dependency ${path} has unsupported syntax`];
        const nodes = [tree.rootNode];
        let count = 0;
        while (nodes.length) {
          const node = nodes.pop()!;
          if (++count > 100000) return [`Dependency ${path} exceeds the syntax budget`];
          if (shadowsIndexedBuiltin(node))
            return [`Dependency ${path} shadows an indexed builtin; part isolation is unverified`];
          nodes.push(...node.namedChildren.filter((child) => child !== null));
        }
      } finally {
        tree.delete();
      }
      pending.push({ source: files[path], path });
    }
  }
  return [];
}

const indexedBuiltins = new Set([
  'translate',
  'rotate',
  'scale',
  'mirror',
  'color',
  'resize',
  'multmatrix',
  'cube',
  'sphere',
  'cylinder',
  'polyhedron',
  'surface',
  'import',
  'text',
  'circle',
  'square',
  'polygon',
  'union',
  'difference',
  'intersection',
  'hull',
  'minkowski',
  'linear_extrude',
  'rotate_extrude',
  'offset',
  'projection',
  'render',
]);
const evaluatedFunctions = new Set([
  'len',
  'abs',
  'floor',
  'ceil',
  'round',
  'sqrt',
  'min',
  'max',
  'pow',
  'sin',
  'cos',
]);
function shadowsIndexedBuiltin(node: Node) {
  const name = node.childForFieldName('name')?.text ?? '';
  return (
    (node.type === 'module_declaration' && indexedBuiltins.has(name)) ||
    (node.type === 'function_declaration' && evaluatedFunctions.has(name))
  );
}

function firstSyntaxError(node: Node): Node | null {
  if (node.type === 'ERROR' || node.isMissing) return node;
  for (const child of node.children) {
    if (!child || (!child.hasError && child.type !== 'ERROR' && !child.isMissing)) continue;
    const found = firstSyntaxError(child);
    if (found) return found;
  }
  return null;
}

/** Selection boxes are deliberately not returned as geometry evidence. */
export function indexModelingParts(source: string): ModelingPartIndex {
  if (!isParserReady()) throw new Error('Part parser is not ready');
  if (source.length > 2 * 1024 * 1024) throw new Error('Part source exceeds 2 MiB');
  const tree = parseModelSource(source);
  if (!tree) throw new Error('Part source could not be parsed');
  const issues: string[] = [];
  try {
    if (tree.rootNode.hasError) {
      // OpenSCAD itself may still compile this; say where the part parser stopped so the agent
      // does not rewrite valid geometry chasing a parser limitation.
      const at = firstSyntaxError(tree.rootNode)?.startPosition;
      throw new Error(
        at
          ? `Part parser cannot read the syntax at line ${at.row + 1}, column ${at.column + 1}. If the model renders, this is a part-index parser limitation, not a model error; do not rewrite the model for it.`
          : 'Part source has syntax errors'
      );
    }
    const pending = [tree.rootNode];
    let visited = 0;
    while (pending.length) {
      const node = pending.pop()!;
      if (++visited > 100000) throw new Error('Part syntax tree exceeds analysis budget');
      // include may emit geometry which the current single-file occurrence index cannot hide.
      if (node.type.includes('include') && /^include\b/.test(node.text.trim()))
        issues.push('include 可产生未索引几何，暂不能保证隔离 / include output is not indexed');
      if (shadowsIndexedBuiltin(node))
        issues.push(
          '源码覆盖了索引器使用的内置操作，当前索引不支持 / Source shadows an indexed builtin'
        );
      if (node.type === 'modifier_chain' && /^[!%]/.test(node.text.trim()))
        issues.push(
          '根 / 背景修饰符会改变输出选择 / Root or background modifiers require explicit output handling'
        );
      pending.push(...node.namedChildren.filter((child) => child !== null));
    }
  } finally {
    tree.delete();
  }
  const components = parseWorkbenchComponents(source);
  if (!components.length) issues.push('No indexed geometry / 未找到可索引几何');
  if (
    components.some((part) => part.unresolved?.includes('层级或实例数量')) ||
    components.length >= 2048
  )
    issues.push('Part expansion reached its limit / 零件展开达到上限');
  return { components, issues: [...new Set(issues)] };
}

const resultKinds = new Set([
  'difference',
  'intersection',
  'hull',
  'minkowski',
  'linear_extrude',
  'rotate_extrude',
  'offset',
  'projection',
  'render',
  'intersection_for',
]);

export function partSelectionIssue(
  part: WorkbenchComponent,
  index: ModelingPartIndex
): string | null {
  if (index.issues.length) return index.issues.join('; ');
  const lineage = index.components.filter(
    (parent) => part.id === parent.id || part.id.startsWith(`${parent.id}/`)
  );
  if (lineage.some((parent) => parent.disabled || parent.empty))
    return 'Disabled or empty occurrence / 实例被禁用或为空';
  const owner = lineage.find((parent) => parent.id !== part.id && resultKinds.has(parent.kind));
  if (owner)
    return `Select result ${owner.id} (${owner.name}), not its operand / 请量测完整运算结果`;
  return null;
}

/** Reuse the workbench's occurrence-aware in-memory edits; never change authored source. */
export function isolateModelingParts(
  source: string,
  index: ModelingPartIndex,
  ids: string[]
): string {
  if (!ids.length || ids.length > 16 || new Set(ids).size !== ids.length)
    throw new Error('Select 1–16 distinct part IDs');
  for (const id of ids) {
    const part = index.components.find((item) => item.id === id);
    if (!part) throw new Error(`Unknown part ID: ${id}; list parts again`);
    const issue = partSelectionIssue(part, index);
    if (issue) throw new Error(issue);
    if (ids.some((other) => id !== other && id.startsWith(`${other}/`)))
      throw new Error('Select a parent or its descendants, not both');
  }
  return applyWorkbenchSelectionVisibility(source, index.components, new Set(ids));
}
