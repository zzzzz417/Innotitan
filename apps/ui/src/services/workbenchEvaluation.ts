import type { Node } from 'web-tree-sitter';

// Deliberately bounded and side-effect free. Unknown expressions stay unknown;
// JavaScript evaluation must never be used for model source.
export type WorkbenchValue = number | string | boolean | WorkbenchValue[];
export type WorkbenchEnvironment = Map<string, WorkbenchValue | undefined>;
export const MAX_WORKBENCH_INSTANCES = 512;
const children = (node: Node): Node[] =>
  node.namedChildren.filter((child): child is Node => child !== null && child.type !== 'comment');

export function evaluateWorkbenchExpression(
  node: Node | null | undefined,
  env: WorkbenchEnvironment,
  depth = 0
): WorkbenchValue | undefined {
  if (!node || depth > 64) return undefined;
  const evaluate = (value: Node | null | undefined) =>
    evaluateWorkbenchExpression(value, env, depth + 1);
  const field = (name: string) => node.childForFieldName(name);
  if (node.type === 'decimal' || node.type === 'integer') {
    const value = Number(node.text);
    return Number.isFinite(value) ? value : undefined;
  }
  if (node.type === 'string') {
    try {
      return JSON.parse(node.text) as string;
    } catch {
      return undefined;
    }
  }
  if (node.text === 'true') return true;
  if (node.text === 'false') return false;
  if (node.type === 'identifier' || node.type === 'special_variable') return env.get(node.text);
  if (node.type === 'parenthesized_expression') return evaluate(children(node)[0]);
  if (node.type === 'list') {
    if (children(node).length > MAX_WORKBENCH_INSTANCES) return undefined;
    const values = children(node).map(evaluate);
    return values.every((value) => value !== undefined) ? (values as WorkbenchValue[]) : undefined;
  }
  if (node.type === 'range') {
    const start = evaluate(field('start'));
    const end = evaluate(field('end'));
    const step = field('increment') ? evaluate(field('increment')) : 1;
    if (typeof start !== 'number' || typeof end !== 'number' || typeof step !== 'number' || !step)
      return undefined;
    const count = Math.max(0, Math.floor((end - start) / step + 1e-9) + 1);
    if (count > MAX_WORKBENCH_INSTANCES) return undefined;
    return Array.from({ length: count }, (_, index) => start + index * step);
  }
  if (node.type === 'index_expression') {
    const value = evaluate(field('value'));
    const index = evaluate(field('index'));
    return Array.isArray(value) && typeof index === 'number' ? value[index] : undefined;
  }
  if (node.type === 'ternary_expression') {
    const condition = evaluate(field('condition'));
    return condition === undefined
      ? undefined
      : evaluate(field(workbenchTruthy(condition) ? 'consequence' : 'alternative'));
  }
  if (node.type === 'unary_expression') {
    const operand = children(node)[0];
    const value = evaluate(operand);
    if (!operand) return undefined;
    const operator = node.text.slice(0, operand.startIndex - node.startIndex).trim();
    if (value === undefined) return undefined;
    return operator === '!'
      ? !workbenchTruthy(value)
      : typeof value === 'number'
        ? operator === '-'
          ? -value
          : value
        : undefined;
  }
  if (node.type === 'binary_expression') {
    const leftNode = field('left');
    const rightNode = field('right');
    if (!leftNode || !rightNode) return undefined;
    const op = node.text
      .slice(leftNode.endIndex - node.startIndex, rightNode.startIndex - node.startIndex)
      .trim();
    const left = evaluate(leftNode);
    if (left === undefined) return undefined;
    if (op === '&&' && !workbenchTruthy(left)) return false;
    if (op === '||' && workbenchTruthy(left)) return true;
    const right = evaluate(rightNode);
    if (right === undefined) return undefined;
    if (op === '==') return JSON.stringify(left) === JSON.stringify(right);
    if (op === '!=') return JSON.stringify(left) !== JSON.stringify(right);
    if (op === '&&') return workbenchTruthy(right);
    if (op === '||') return workbenchTruthy(right);
    if (typeof left !== 'number' || typeof right !== 'number') return undefined;
    const value =
      op === '+'
        ? left + right
        : op === '-'
          ? left - right
          : op === '*'
            ? left * right
            : op === '/'
              ? left / right
              : op === '%'
                ? left % right
                : op === '^'
                  ? left ** right
                  : undefined;
    if (value !== undefined) return Number.isFinite(value) ? value : undefined;
    return op === '<'
      ? left < right
      : op === '<='
        ? left <= right
        : op === '>'
          ? left > right
          : op === '>='
            ? left >= right
            : undefined;
  }
  if (node.type === 'function_call') {
    const name = field('function')?.text;
    const args = field('arguments');
    const values = args ? children(args).map(evaluate) : [];
    if (values.some((value) => value === undefined)) return undefined;
    if (name === 'len' && (Array.isArray(values[0]) || typeof values[0] === 'string'))
      return values[0].length;
    if (values.some((value) => typeof value !== 'number')) return undefined;
    const numbers = values as number[];
    const functions: Record<string, (...args: number[]) => number> = {
      abs: Math.abs,
      floor: Math.floor,
      ceil: Math.ceil,
      round: Math.round,
      sqrt: Math.sqrt,
      min: Math.min,
      max: Math.max,
      pow: Math.pow,
      sin: (a) => Math.sin((a * Math.PI) / 180),
      cos: (a) => Math.cos((a * Math.PI) / 180),
    };
    const result = name ? functions[name]?.(...numbers) : undefined;
    return result !== undefined && Number.isFinite(result) ? result : undefined;
  }
  return undefined;
}

export function workbenchTruthy(value: WorkbenchValue): boolean {
  return Array.isArray(value) ? value.length > 0 : Boolean(value);
}

export function workbenchScopeEnvironment(
  node: Node,
  inherited: WorkbenchEnvironment
): WorkbenchEnvironment {
  const env = new Map(inherited);
  const assignments = children(node).filter((child) => child.type === 'assignment');
  const pending = new Map(
    assignments.map((assignment) => [
      assignment.childForFieldName('left')!.text,
      assignment.childForFieldName('right'),
    ])
  );
  // Hide inherited values for locally defined names and resolve forward references.
  pending.forEach((_, name) => env.set(name, undefined));
  for (let pass = 0; pass < pending.size + 1; pass++) {
    for (const [name, expression] of pending) {
      const value = evaluateWorkbenchExpression(expression, env);
      if (value !== undefined) env.set(name, value);
    }
  }
  return env;
}

export function workbenchModuleEnvironment(
  declaration: Node,
  call: Node,
  lexical: WorkbenchEnvironment,
  caller: WorkbenchEnvironment
): WorkbenchEnvironment {
  const env = new Map(lexical);
  const args = call.childForFieldName('arguments');
  const values = args ? children(args) : [];
  const parameters = declaration.childForFieldName('parameters');
  let position = 0;
  for (const parameter of parameters ? children(parameters) : []) {
    const name =
      parameter.type === 'assignment' ? parameter.childForFieldName('left')!.text : parameter.text;
    const named = values.find(
      (value) => value.type === 'assignment' && value.childForFieldName('left')?.text === name
    );
    const positional = values.filter((value) => value.type !== 'assignment')[position++];
    env.set(
      name,
      named
        ? evaluateWorkbenchExpression(named.childForFieldName('right'), caller)
        : positional
          ? evaluateWorkbenchExpression(positional, caller)
          : evaluateWorkbenchExpression(parameter.childForFieldName('right'), env)
    );
  }
  // Special variables retain their dynamic scope.
  caller.forEach((value, name) => {
    if (name.startsWith('$')) env.set(name, value);
  });
  return env;
}

export function workbenchIterations(
  node: Node,
  inherited: WorkbenchEnvironment
): Array<{ env: WorkbenchEnvironment; condition: string }> | undefined {
  const args = children(node).find((child) => child.type === 'parenthesized_assignments');
  if (!args) return undefined;
  let iterations = [{ env: inherited, condition: '' }];
  for (const assignment of children(args)) {
    const name = assignment.childForFieldName('left')?.text;
    if (!name) return undefined;
    const next: typeof iterations = [];
    for (const current of iterations) {
      const values = evaluateWorkbenchExpression(
        assignment.childForFieldName('right'),
        current.env
      );
      if (!Array.isArray(values) || values.length + next.length > MAX_WORKBENCH_INSTANCES)
        return undefined;
      for (const value of values) {
        const env = new Map(current.env);
        env.set(name, value);
        next.push({
          env,
          condition: [current.condition, `${name} == ${JSON.stringify(value)}`]
            .filter(Boolean)
            .join(' && '),
        });
      }
    }
    iterations = next;
  }
  return iterations;
}
