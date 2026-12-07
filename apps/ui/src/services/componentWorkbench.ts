import * as THREE from 'three';
import { boundsFromBox, workbenchWrapperMatrix } from './workbenchSpatial';
import type { Node } from 'web-tree-sitter';
import { isParserReady, parse } from '../utils/formatter/parser';
import { parseModelSource } from './modeling/sourceParse';
import {
  evaluateWorkbenchExpression,
  workbenchIterations,
  workbenchModuleEnvironment,
  workbenchScopeEnvironment,
  workbenchTruthy,
  type WorkbenchEnvironment,
} from './workbenchEvaluation';
import {
  applyWorkbenchOccurrenceEdits,
  type WorkbenchEditScope,
  type WorkbenchSourceRange,
} from './workbenchOccurrenceEdits';

export interface WorkbenchTransform {
  position: [number, number, number];
  rotation: [number, number, number];
  scale: [number, number, number];
}

export interface WorkbenchComponent {
  id: string;
  parentId: string | null;
  depth: number;
  name: string;
  kind: string;
  type: 'primitive' | 'instance' | 'boolean' | 'group' | 'generator';
  line: number;
  start: number;
  end: number;
  source: string;
  disabled: boolean;
  transform: WorkbenchTransform;
  transformPrefixLength: number;
  editScopes: WorkbenchEditScope[];
  parentWorldMatrix?: number[] | null;
  /** Full frame after this occurrence's placement wrappers, in OpenSCAD coordinates. */
  worldMatrix?: number[] | null;
  unresolved?: string;
  empty?: boolean;
}

export interface WorkbenchGeometryParameters {
  size?: [number, number, number];
  radius?: number;
  radius2?: number;
  height?: number;
}

/** World-space bounds used by the workbench viewport handles. Coordinates are
 * expressed in OpenSCAD's X/Y/Z order so the viewport can project them into
 * the renderer's camera space without changing the source model. */
export interface WorkbenchComponentBounds {
  size: [number, number, number];
  worldCorners: Array<{ x: number; y: number; z: number }>;
  worldCenter: { x: number; y: number; z: number };
}

const PRIMITIVES = new Set([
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
]);
const WRAPPERS = new Set([
  'translate',
  'rotate',
  'scale',
  'mirror',
  'color',
  'resize',
  'multmatrix',
]);
const BOOLEANS = new Set(['union', 'difference', 'intersection']);
const GENERATORS = new Set([
  'hull',
  'minkowski',
  'linear_extrude',
  'rotate_extrude',
  'offset',
  'projection',
  'render',
]);
const STATEMENTS = new Set([
  'transform_chain',
  'modifier_chain',
  'union_block',
  'for_block',
  'intersection_for_block',
  'if_block',
  'let_block',
  'assign_block',
]);
const LABELS: Record<string, string> = {
  cube: '立方体',
  sphere: '球体',
  cylinder: '圆柱体',
  union: '并集',
  difference: '差集',
  intersection: '交集',
  group: '分组',
  for: '循环阵列',
  intersection_for: '交集阵列',
  if: '条件对象',
  let: '参数对象',
  assign: '参数对象',
  hull: '凸包',
  minkowski: '闵可夫斯基',
  linear_extrude: '线性拉伸',
  rotate_extrude: '旋转拉伸',
  import: '导入对象',
};

function defaultTransform(): WorkbenchTransform {
  return { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] };
}

function namedChildren(node: Node): Node[] {
  return node.namedChildren.filter((child): child is Node => child !== null);
}

function statementChildren(node: Node): Node[] {
  return namedChildren(node).filter((child) => STATEMENTS.has(child.type));
}

function callName(node: Node): string {
  return (
    namedChildren(node)
      .find((child) => child.type === 'module_call')
      ?.childForFieldName('name')?.text ?? ''
  );
}

function conditionalBranch(node: Node, active: boolean): Node | undefined {
  // The grammar assigns "alternative" to both the else token and its statement.
  return node
    .childrenForFieldName(active ? 'consequence' : 'alternative')
    .find((child): child is Node => child !== null && child.isNamed && STATEMENTS.has(child.type));
}

// Only replace a numeric T/R/S prefix when its order is unambiguous. Other
// transforms, expressions, colors and modifiers remain intact under an offset.
function editableTransform(source: string) {
  const transform = defaultTransform();
  let length = 0;
  let previous = -1;
  const keys = ['translate', 'rotate', 'scale'];
  while (true) {
    const match = source
      .slice(length)
      .match(/^\s*(translate|rotate|scale)\s*\(\s*\[([^\]]+)\]\s*\)\s*/);
    if (!match) break;
    const values = match[2].split(',').map((value) => value.trim());
    const order = keys.indexOf(match[1]);
    if (
      order <= previous ||
      values.length !== 3 ||
      values.some((value) => !value || !Number.isFinite(Number(value)))
    ) {
      return { transform: defaultTransform(), length: 0 };
    }
    transform[(['position', 'rotation', 'scale'] as const)[order]] = values.map(Number) as [
      number,
      number,
      number,
    ];
    length += match[0].length;
    previous = order;
  }
  return { transform, length };
}

/** Index evaluated scene occurrences while retaining a route back to their
 * editable call sites. Never expose an unused module definition as an object. */
export function parseWorkbenchComponents(source: string): WorkbenchComponent[] {
  if (!isParserReady()) return [];
  const tree = parseModelSource(source);
  if (!tree) return [];
  try {
    if (tree.rootNode.hasError) return [];
    const components: WorkbenchComponent[] = [];
    const counters = new Map<string, number>();
    type Modules = Map<string, { declaration: Node; env: WorkbenchEnvironment }>;
    const range = (node: Node): WorkbenchSourceRange => ({
      start: node.startIndex,
      end: node.endIndex,
      source: node.text,
    });
    const moduleScope = (node: Node, inherited: Modules, env: WorkbenchEnvironment): Modules => {
      const modules = new Map(inherited);
      for (const declaration of namedChildren(node).filter(
        (child) => child.type === 'module_declaration'
      )) {
        modules.set(declaration.childForFieldName('name')!.text, { declaration, env });
      }
      return modules;
    };
    const isAssembly = (body: Node, modules: Modules, seen = new Set<number>()): boolean => {
      // Explicit part markers also expose a single child of an otherwise atomic module.
      if (
        namedChildren(body).some(
          (child) =>
            child.type === 'comment' && /\/\/\s*@studio\s+\{.*"part_id"\s*:/.test(child.text)
        )
      )
        return true;
      if (body.type === 'union_block') {
        const children = statementChildren(body);
        return (
          children.length > 1 || (children.length === 1 && isAssembly(children[0], modules, seen))
        );
      }
      if (['for_block', 'if_block', 'let_block', 'assign_block'].includes(body.type)) return true;
      const name = callName(body);
      if (WRAPPERS.has(name) || body.type === 'modifier_chain') {
        const child = statementChildren(body)[0];
        return Boolean(child && isAssembly(child, modules, seen));
      }
      const declaration = modules.get(name)?.declaration;
      if (!declaration || seen.has(declaration.startIndex)) return false;
      const nested = declaration.childForFieldName('body');
      return Boolean(
        nested && isAssembly(nested, modules, new Set([...seen, declaration.startIndex]))
      );
    };
    const visit = (
      initial: Node,
      parentId: string | null,
      index: number,
      depth: number,
      inherited: WorkbenchEnvironment,
      inheritedModules: Modules,
      scopes: WorkbenchEditScope[] = [],
      stack: number[] = [],
      parentWorld: THREE.Matrix4 | null = new THREE.Matrix4()
    ) => {
      let outer = initial;
      let node = outer;
      let env = inherited;
      let modules = inheritedModules;
      let disabled = false;
      let world = parentWorld?.clone() ?? null;
      // Transform chains belong to the object they place, not separate rows.
      while (true) {
        if (node.type === 'modifier_chain') {
          disabled ||= namedChildren(node).some(
            (child) => child.type === 'modifier' && child.text === '*'
          );
          const child = statementChildren(node)[0];
          if (!child) return;
          node = child;
        } else if (node.type === 'transform_chain' && WRAPPERS.has(callName(node))) {
          const wrapper = workbenchWrapperMatrix(node, env);
          world = world && wrapper ? world.multiply(wrapper) : null;
          const child = statementChildren(node)[0];
          if (!child) return;
          node = child;
        } else if (node.type === 'union_block' && statementChildren(node).length === 1) {
          env = workbenchScopeEnvironment(node, env);
          modules = moduleScope(node, modules, env);
          if (node.text.startsWith('{ /* @workbench-instance */')) {
            let branch: Node | undefined = statementChildren(node)[0];
            while (branch?.type === 'if_block') {
              const condition = evaluateWorkbenchExpression(
                branch.childForFieldName('condition'),
                env
              );
              if (condition === undefined) break;
              branch = conditionalBranch(branch, workbenchTruthy(condition));
              while (branch?.type === 'union_block' && statementChildren(branch).length === 1)
                branch = statementChildren(branch)[0];
            }
            if (!branch) return;
            outer = branch;
            node = branch;
            continue;
          }
          node = statementChildren(node)[0];
        } else break;
      }
      const name =
        node.type === 'transform_chain'
          ? callName(node)
          : node.type === 'union_block'
            ? 'group'
            : node.type.replace(/_block$/, '');
      if (!name) return;
      const type: WorkbenchComponent['type'] =
        node.type === 'union_block'
          ? 'group'
          : BOOLEANS.has(name)
            ? 'boolean'
            : PRIMITIVES.has(name)
              ? 'primitive'
              : GENERATORS.has(name) || node.type !== 'transform_chain'
                ? 'generator'
                : 'instance';
      const kind = type === 'instance' ? 'module' : name;
      const displayName = name.replace(/^__workbench_\d+_/, '');
      const count = (counters.get(displayName) ?? 0) + 1;
      counters.set(displayName, count);
      const text = source.slice(outer.startIndex, outer.endIndex);
      const editable = editableTransform(text);
      const id = `${parentId ?? 'object'}/${index}`;
      const component: WorkbenchComponent = {
        id,
        parentId,
        depth,
        kind,
        type,
        name: `${LABELS[displayName] ?? displayName} ${count}`,
        start: outer.startIndex,
        end: outer.endIndex,
        line: outer.startPosition.row + 1,
        source: text,
        disabled,
        transform: editable.transform,
        transformPrefixLength: editable.length,
        editScopes: scopes,
        parentWorldMatrix: parentWorld?.toArray() ?? null,
        worldMatrix: world?.toArray() ?? null,
      };
      components.push(component);
      if (depth >= 32 || components.length >= 2048) {
        component.unresolved = '层级或实例数量超出展开上限';
        return;
      }
      const descend = (
        children: Node[],
        childEnv = env,
        childModules = modules,
        childScopes = scopes,
        childStack = stack
      ) => {
        children.forEach((child, childIndex) => {
          if (components.length < 2048)
            visit(
              child,
              id,
              childIndex,
              depth + 1,
              childEnv,
              childModules,
              childScopes,
              childStack,
              world
            );
          else component.unresolved = '实例数量超出展开上限';
        });
        component.empty = children.length === 0;
      };
      if (node.type === 'if_block') {
        const condition = evaluateWorkbenchExpression(node.childForFieldName('condition'), env);
        if (condition === undefined) {
          component.unresolved = '当前条件无法确定，保留整个条件对象';
          return;
        }
        const branch = conditionalBranch(node, workbenchTruthy(condition));
        descend(branch ? [branch] : []);
      } else if (node.type === 'for_block') {
        const iterations = workbenchIterations(node, env);
        const body = node.childForFieldName('body');
        if (!iterations || !body) {
          component.unresolved = '阵列参数无法确定或超过 512 个实例';
          return;
        }
        component.empty = iterations.length === 0;
        iterations.forEach((iteration, iterationIndex) => {
          if (components.length >= 2048) {
            component.unresolved = '实例数量超出展开上限';
            return;
          }
          visit(
            body,
            id,
            iterationIndex,
            depth + 1,
            iteration.env,
            modules,
            [
              ...scopes,
              {
                kind: 'iteration',
                target: range(body),
                container: range(body),
                condition: iteration.condition,
              },
            ],
            stack,
            world
          );
        });
      } else if (node.type === 'let_block' || node.type === 'assign_block') {
        const assignments = namedChildren(node).find(
          (child) => child.type === 'parenthesized_assignments'
        );
        const body = node.childForFieldName('body');
        descend(
          body ? [body] : [],
          assignments ? workbenchScopeEnvironment(assignments, env) : env
        );
      } else if (type === 'instance') {
        const binding = modules.get(name);
        const body = binding?.declaration.childForFieldName('body');
        if (!binding || !body || !isAssembly(body, modules)) return;
        if (stack.includes(binding.declaration.startIndex)) {
          component.unresolved = '递归组件保留为整体';
          return;
        }
        // children() and caller-supplied geometry need the renderer's instance map.
        if (statementChildren(node).length || /\bchildren\s*\(/.test(body.text)) {
          component.unresolved = '包含动态子对象，保留为整体';
          return;
        }
        const call = namedChildren(node).find((child) => child.type === 'module_call')!;
        const parameters = workbenchModuleEnvironment(binding.declaration, call, binding.env, env);
        const childEnv = workbenchScopeEnvironment(body, parameters);
        const childModules = moduleScope(body, modules, childEnv);
        descend(
          body.type === 'union_block' ? statementChildren(body) : [body],
          childEnv,
          childModules,
          [
            ...scopes,
            { kind: 'module', target: range(node), container: range(binding.declaration) },
          ],
          [...stack, binding.declaration.startIndex]
        );
      }
      if (
        type === 'boolean' ||
        type === 'group' ||
        (type === 'generator' && GENERATORS.has(name))
      ) {
        const body = node.type === 'union_block' ? node : statementChildren(node)[0];
        const children =
          body?.type === 'union_block' ? statementChildren(body) : body ? [body] : [];
        const childEnv = body ? workbenchScopeEnvironment(body, env) : env;
        descend(children, childEnv, body ? moduleScope(body, modules, childEnv) : modules);
      }
    };
    const env = workbenchScopeEnvironment(tree.rootNode, new Map());
    const modules = moduleScope(tree.rootNode, new Map(), env);
    statementChildren(tree.rootNode).forEach((node, index) =>
      visit(node, null, index, 0, env, modules)
    );
    return components;
  } finally {
    tree.delete();
  }
}

export function isWorkbenchRestricted(
  component: WorkbenchComponent,
  _components: WorkbenchComponent[],
  ids: ReadonlySet<string>
): boolean {
  for (const id of ids) if (component.id === id || component.id.startsWith(`${id}/`)) return true;
  return false;
}

/** Inputs belong to the evaluated result, not separate viewport objects. */
export function workbenchResultOwner(
  component: WorkbenchComponent,
  components: WorkbenchComponent[]
): WorkbenchComponent | undefined {
  return components.find(
    (parent) =>
      component.id.startsWith(`${parent.id}/`) &&
      (parent.type === 'boolean' ||
        GENERATORS.has(parent.kind) ||
        parent.kind === 'intersection_for')
  );
}

export function workbenchSceneObjects(components: WorkbenchComponent[]): WorkbenchComponent[] {
  return components.filter(
    (component) =>
      !component.empty &&
      !workbenchResultOwner(component, components) &&
      (component.type === 'boolean' ||
        GENERATORS.has(component.kind) ||
        component.kind === 'intersection_for' ||
        !components.some((child) => child.parentId === component.id))
  );
}

function currentExpression(source: string, component: WorkbenchComponent): string | null {
  const original = source.slice(component.start, component.end);
  return original === component.source ? original : null;
}

function replaceComponent(
  source: string,
  component: WorkbenchComponent,
  replacement: string
): string {
  if (currentExpression(source, component) === null) return source;
  return applyWorkbenchOccurrenceEdits(source, [
    { range: component, replacement, scopes: component.editScopes },
  ]);
}

type GeometryField = {
  key: keyof WorkbenchGeometryParameters;
  value: number | [number, number, number];
  start: number;
  end: number;
};

// Component objects are immutable snapshots produced by parseWorkbenchComponents.
// Cache their parsed fields for the lifetime of that snapshot so bounds,
// inspector and edit helpers do not parse the same subtree repeatedly.
const geometryFieldCache = new WeakMap<WorkbenchComponent, GeometryField[]>();
const componentBoundsCache = new WeakMap<WorkbenchComponent, WorkbenchComponentBounds>();

function geometryFields(component: WorkbenchComponent): GeometryField[] {
  if (component.type !== 'primitive' || !isParserReady()) return [];
  const cached = geometryFieldCache.get(component);
  if (cached) return cached;
  const tree = parse(component.source);
  if (!tree) return [];
  try {
    let node = statementChildren(tree.rootNode)[0];
    while (node && (node.type !== 'transform_chain' || callName(node) !== component.kind)) {
      node = statementChildren(node)[0];
    }
    const args = node
      ? namedChildren(node)
          .find((child) => child.type === 'module_call')
          ?.childForFieldName('arguments')
      : null;
    const fields: GeometryField[] = [];
    let position = 0;
    for (const argument of args ? namedChildren(args) : []) {
      if (argument.type === 'comment') continue;
      const named = argument.type === 'assignment';
      const name = named
        ? argument.childForFieldName('left')?.text
        : (component.kind === 'cube'
            ? ['size', 'center']
            : component.kind === 'sphere'
              ? ['r']
              : ['h', 'r1', 'r2', 'center'])[position++];
      const value = named ? argument.childForFieldName('right') : argument;
      if (!value || !name) continue;
      const key =
        component.kind === 'cube' && name === 'size'
          ? 'size'
          : name === 'h'
            ? 'height'
            : name === 'r' || name === 'r1'
              ? 'radius'
              : name === 'r2'
                ? 'radius2'
                : null;
      if (!key) continue;
      const numeric = value.text.trim();
      if (key === 'size') {
        const vector = numeric
          .match(/^\[([^\]]+)\]$/)?.[1]
          .split(',')
          .map((part) => part.trim());
        if (vector?.length === 3 && vector.every((part) => part && Number.isFinite(Number(part)))) {
          fields.push({
            key,
            value: vector.map(Number) as [number, number, number],
            start: value.startIndex,
            end: value.endIndex,
          });
        }
      } else if (/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(numeric)) {
        fields.push({ key, value: Number(numeric), start: value.startIndex, end: value.endIndex });
      }
    }
    geometryFieldCache.set(component, fields);
    return fields;
  } finally {
    tree.delete();
  }
}

export function parseWorkbenchGeometry(component: WorkbenchComponent): WorkbenchGeometryParameters {
  return Object.fromEntries(geometryFields(component).map(({ key, value }) => [key, value]));
}

export function applyWorkbenchGeometry(
  source: string,
  component: WorkbenchComponent,
  parameters: WorkbenchGeometryParameters
): string {
  let replacement = component.source;
  for (const field of geometryFields(component).sort((a, b) => b.start - a.start)) {
    const value = parameters[field.key];
    if (
      value === undefined ||
      (Array.isArray(value)
        ? value.some((item) => !Number.isFinite(item))
        : !Number.isFinite(value))
    )
      continue;
    const text = Array.isArray(value) ? tuple(value) : String(Number(value.toFixed(4)));
    replacement = replacement.slice(0, field.start) + text + replacement.slice(field.end);
  }
  return replaceComponent(source, component, replacement);
}

/** Return the editable primitive's dimensions, including the current
 * transform scale. Assemblies and unsupported primitives get a conservative
 * box so they still have useful transform handles. */
export function getWorkbenchComponentBounds(
  component: WorkbenchComponent,
  parameters?: WorkbenchGeometryParameters,
  transform: WorkbenchTransform = component.transform
): WorkbenchComponentBounds {
  if (!parameters && transform === component.transform) {
    const cached = componentBoundsCache.get(component);
    if (cached) return cached;
  }
  const resolvedParameters = parameters ?? parseWorkbenchGeometry(component);
  let size: [number, number, number];
  if (resolvedParameters.size) {
    size = [...resolvedParameters.size] as [number, number, number];
  } else if (component.kind === 'sphere') {
    const diameter = Math.max(0.5, (resolvedParameters.radius ?? 10) * 2);
    size = [diameter, diameter, diameter];
  } else if (component.kind === 'cylinder' || component.kind === 'cone') {
    const radius = Math.max(0.25, resolvedParameters.radius ?? resolvedParameters.radius2 ?? 10);
    size = [radius * 2, radius * 2, Math.max(0.5, resolvedParameters.height ?? 20)];
  } else {
    size = [20, 20, 20];
  }
  const centered = component.kind === 'sphere' || /center\s*=\s*true/.test(component.source);
  if (component.kind === 'cube' && !resolvedParameters.size) {
    const scalar = component.source.match(/cube\s*\(\s*(?:size\s*=\s*)?(\d+(?:\.\d+)?)/)?.[1];
    if (scalar) size = [Number(scalar), Number(scalar), Number(scalar)];
  }
  const min = new THREE.Vector3(
    centered || component.kind !== 'cube' ? -size[0] / 2 : 0,
    centered || component.kind !== 'cube' ? -size[1] / 2 : 0,
    centered ? -size[2] / 2 : 0
  );
  const max = min.clone().add(new THREE.Vector3(...size));
  const localMatrix = new THREE.Matrix4()
    .makeTranslation(...transform.position)
    .multiply(
      new THREE.Matrix4().makeRotationFromEuler(
        new THREE.Euler(
          ...(transform.rotation.map(THREE.MathUtils.degToRad) as [number, number, number]),
          'ZYX'
        )
      )
    )
    .multiply(new THREE.Matrix4().makeScale(...transform.scale));
  const matrix = component.parentWorldMatrix
    ? new THREE.Matrix4().fromArray(component.parentWorldMatrix).multiply(localMatrix)
    : localMatrix;
  const points = [
    [min.x, min.y, min.z],
    [max.x, min.y, min.z],
    [max.x, max.y, min.z],
    [min.x, max.y, min.z],
    [min.x, min.y, max.z],
    [max.x, min.y, max.z],
    [max.x, max.y, max.z],
    [min.x, max.y, max.z],
  ];
  const result = {
    size: size.map((value, index) => Math.abs(value * transform.scale[index])) as [
      number,
      number,
      number,
    ],
    worldCorners: points.map(([x, y, z]) => new THREE.Vector3(x, y, z).applyMatrix4(matrix)),
    worldCenter: min.clone().add(max).multiplyScalar(0.5).applyMatrix4(matrix),
  };
  if (!parameters && transform === component.transform) componentBoundsCache.set(component, result);
  return result;
}

/**
 * Compute one approximate world-space box for the selected workbench roots.
 * Container nodes (groups, booleans, generators and module instances) use
 * their visible descendants so the guide follows the actual model footprint
 * instead of the generic fallback dimensions used for unsupported primitives.
 */
export function getWorkbenchSelectionBounds(
  components: WorkbenchComponent[],
  selectedIds: ReadonlySet<string>,
  excludedIds: ReadonlySet<string> = new Set()
): WorkbenchComponentBounds | null {
  const childrenByParent = new Map<string, WorkbenchComponent[]>();
  for (const component of components) {
    if (!component.parentId) continue;
    const children = childrenByParent.get(component.parentId) ?? [];
    children.push(component);
    childrenByParent.set(component.parentId, children);
  }
  const resolved = new Map<string, WorkbenchComponentBounds | null>();

  const merge = (bounds: WorkbenchComponentBounds[]) => {
    if (!bounds.length) return null;
    const box = new THREE.Box3();
    for (const item of bounds)
      item.worldCorners.forEach((point) =>
        box.expandByPoint(new THREE.Vector3(point.x, point.y, point.z))
      );
    return boundsFromBox(box);
  };

  const resolve = (component: WorkbenchComponent): WorkbenchComponentBounds | null => {
    // Hidden/disabled nodes should not contribute to a visible selection. Empty
    // and unresolved nodes still need a conservative box, though: they are
    // valid tree selections and the workbench must keep a manipulator visible
    // for every selectable component.
    if (isWorkbenchRestricted(component, components, excludedIds)) return null;
    const cached = resolved.get(component.id);
    if (cached !== undefined) return cached;
    const children = childrenByParent.get(component.id) ?? [];
    const childBounds = children
      .map(resolve)
      .filter((item): item is WorkbenchComponentBounds => item !== null);
    const result = childBounds.length ? merge(childBounds) : getWorkbenchComponentBounds(component);
    resolved.set(component.id, result);
    return result;
  };

  const roots = components.filter(
    (component) =>
      selectedIds.has(component.id) &&
      !isWorkbenchRestricted(component, components, excludedIds) &&
      !components.some(
        (ancestor) => selectedIds.has(ancestor.id) && component.id.startsWith(`${ancestor.id}/`)
      )
  );
  return merge(
    roots.map(resolve).filter((item): item is WorkbenchComponentBounds => item !== null)
  );
}

/** Apply a single viewport dimension edit to the source primitive. */
export function applyWorkbenchDimension(
  source: string,
  component: WorkbenchComponent,
  axis: 'width' | 'depth' | 'height',
  value: number
): string {
  if (!Number.isFinite(value) || value <= 0) return source;
  const parameters = parseWorkbenchGeometry(component);
  const next: WorkbenchGeometryParameters = { ...parameters };
  if (parameters.size) {
    const size = [...parameters.size] as [number, number, number];
    size[axis === 'width' ? 0 : axis === 'depth' ? 1 : 2] = value;
    next.size = size;
  } else if (component.kind === 'sphere') {
    next.radius = value / 2;
  } else if (component.kind === 'cylinder' || component.kind === 'cone') {
    if (axis === 'height') next.height = value;
    else {
      next.radius = value / 2;
      if (component.kind === 'cone' && parameters.radius2 !== undefined) next.radius2 = value / 2;
    }
  } else {
    return source;
  }
  return applyWorkbenchGeometry(source, component, next);
}

function tuple(value: [number, number, number]): string {
  return `[${value.map((item) => Number(item.toFixed(4))).join(', ')}]`;
}

export function applyWorkbenchTransform(
  source: string,
  component: WorkbenchComponent,
  transform: WorkbenchTransform
): string {
  const body = component.source.slice(component.transformPrefixLength).trim();
  const wrapped = body.startsWith('{') && body.endsWith('}') ? body : `{ ${body} }`;
  return replaceComponent(
    source,
    component,
    `translate(${tuple(transform.position)}) rotate(${tuple(transform.rotation)}) scale(${tuple(transform.scale)}) ${wrapped}`
  );
}

export type WorkbenchBooleanOperation = 'union' | 'difference' | 'intersection';
export type WorkbenchMirrorAxis = 'x' | 'y' | 'z';

export function applyWorkbenchMirror(
  source: string,
  component: WorkbenchComponent,
  axis: WorkbenchMirrorAxis
): string {
  const vector = axis === 'x' ? '[1, 0, 0]' : axis === 'y' ? '[0, 1, 0]' : '[0, 0, 1]';
  return replaceComponent(source, component, `mirror(${vector}) { ${component.source} }`);
}

/** Only siblings can be combined without changing their coordinate scope. The
 * selected object remains the first operand, especially for subtraction. */
export function applyWorkbenchBoolean(
  source: string,
  first: WorkbenchComponent,
  second: WorkbenchComponent,
  operation: WorkbenchBooleanOperation
): string {
  if (
    first.id === second.id ||
    first.parentId !== second.parentId ||
    currentExpression(source, first) === null ||
    currentExpression(source, second) === null
  )
    return source;
  const [earlier, later] = [first, second].sort((a, b) => a.start - b.start);
  if (earlier.end > later.start) return source;
  const block = `${operation}() {\n  ${first.source}\n  ${second.source}\n}`;
  const between = source.slice(earlier.end, later.start);
  if (JSON.stringify(first.editScopes) !== JSON.stringify(second.editScopes)) return source;
  return applyWorkbenchOccurrenceEdits(source, [
    {
      range: {
        start: earlier.start,
        end: later.end,
        source: source.slice(earlier.start, later.end),
      },
      replacement: block + (/^\s*$/.test(between) ? '' : between),
      scopes: first.editScopes,
    },
  ]);
}

export type WorkbenchPrimitive = 'cube' | 'cylinder' | 'sphere' | 'cone';
export function appendWorkbenchPrimitive(source: string, primitive: WorkbenchPrimitive): string {
  const examples: Record<WorkbenchPrimitive, string> = {
    cube: 'cube([20, 20, 20], center=true);',
    cylinder: 'cylinder(h=20, r=10, center=true);',
    sphere: 'sphere(r=12);',
    cone: 'cylinder(h=20, r1=12, r2=4, center=true);',
  };
  return `${source}${source.length === 0 || source.endsWith('\n') ? '' : '\n'}${examples[primitive]}\n`;
}

export function hasWorkbenchTransform(transform: WorkbenchTransform): boolean {
  return (
    transform.position.some((value) => value !== 0) ||
    transform.rotation.some((value) => value !== 0) ||
    transform.scale.some((value) => value !== 1)
  );
}

/** Viewport-only visibility. Disable complete expressions and avoid overlapping
 * edits when both a parent and a child are hidden. Never persist these modifiers. */
export function applyWorkbenchVisibility(
  source: string,
  components: WorkbenchComponent[],
  hiddenIds: ReadonlySet<string>
): string {
  const hidden = components.filter(
    (component) =>
      hiddenIds.has(component.id) &&
      !workbenchResultOwner(component, components) &&
      !components.some(
        (parent) => hiddenIds.has(parent.id) && component.id.startsWith(`${parent.id}/`)
      )
  );
  return applyWorkbenchOccurrenceEdits(
    source,
    hidden
      .filter((component) => !component.disabled)
      .map((component) => ({
        range: component,
        replacement: '*' + component.source,
        scopes: component.editScopes,
      }))
  );
}

/** Preserve viewport state across grouping/reparenting by matching expressions;
 * position is used only when the whole tree structure is unchanged. */
export function reconcileWorkbenchIds(
  before: WorkbenchComponent[],
  after: WorkbenchComponent[]
): Map<string, string> {
  const mapping = new Map<string, string>();
  const sameStructure =
    before.length === after.length &&
    before.every(
      (previous, index) => previous.id === after[index].id && previous.kind === after[index].kind
    );
  if (sameStructure) return new Map(before.map((previous) => [previous.id, previous.id]));
  const remaining = new Set(after);
  for (const previous of before) {
    const match = [...remaining].find(
      (next) => next.source === previous.source && next.kind === previous.kind
    );
    if (match) {
      mapping.set(previous.id, match.id);
      remaining.delete(match);
    }
  }
  return mapping;
}

/** Apply one world-space operation to disjoint selected occurrences atomically. */
export function applyWorkbenchSelectionTransform(
  source: string,
  components: WorkbenchComponent[],
  selectedIds: ReadonlySet<string>,
  matrix: THREE.Matrix4
): string {
  const roots = components.filter(
    (component) =>
      selectedIds.has(component.id) &&
      !components.some(
        (ancestor) => selectedIds.has(ancestor.id) && component.id.startsWith(`${ancestor.id}/`)
      )
  );
  const edits = roots.map((component) => {
    // A dynamic wrapper can leave the parent matrix unresolved. Keep the
    // occurrence editable by applying the selection delta in local space;
    // the source wrapper remains intact inside the generated multmatrix.
    const parent = component.parentWorldMatrix
      ? new THREE.Matrix4().fromArray(component.parentWorldMatrix)
      : new THREE.Matrix4();
    if (Math.abs(parent.determinant()) < 1e-10) throw new Error('父对象缩放为零，无法进行视口变换');
    const local = parent.clone().invert().multiply(matrix).multiply(parent).transpose().toArray();
    const rows = [0, 1, 2, 3].map((row) =>
      local.slice(row * 4, row * 4 + 4).map((value) => Number(value.toFixed(8)))
    );
    return {
      range: component,
      scopes: component.editScopes,
      replacement: `multmatrix(${JSON.stringify(rows)}) { ${component.source} }`,
    };
  });
  return applyWorkbenchOccurrenceEdits(source, edits);
}
