/** Parser for OpenSCAD's evaluated .csg output, never for executable source. */
import { ExportValidationError } from './exportErrors';

export type CsgValue = number | boolean | string | null | CsgValue[];
export interface CsgNode {
  name: string;
  args: Record<string, CsgValue>;
  children: CsgNode[];
  modifier: string;
}

export class ExactStepError extends ExportValidationError {
  /** Child-index path of the deepest CSG node whose CAD replay failed, when known. */
  nodePath?: number[];
  constructor(message: string, nodePath?: number[]) {
    super(message);
    this.name = 'ExactStepError';
    this.nodePath = nodePath;
  }
}

const MAX_CSG_LENGTH = 8_000_000;
const MAX_NODES = 10_000;
const MAX_DEPTH = 128;

export function parseStepCsg(source: string): CsgNode[] {
  if (source.length > MAX_CSG_LENGTH) throw new ExactStepError('CSG exceeds the STEP size limit.');
  let pos = 0;
  let nodes = 0;
  function fail(message: string): never {
    throw new ExactStepError(`${message} (CSG offset ${pos})`);
  }
  function whitespace() {
    while (pos < source.length) {
      if (/\s/.test(source[pos])) pos++;
      else if (source.startsWith('//', pos)) {
        const end = source.indexOf('\n', pos + 2);
        pos = end < 0 ? source.length : end + 1;
      } else if (source.startsWith('/*', pos)) {
        const end = source.indexOf('*/', pos + 2);
        if (end < 0) fail('Unterminated CSG comment');
        pos = end + 2;
      } else break;
    }
  }
  function take(token: string): boolean {
    whitespace();
    if (!source.startsWith(token, pos)) return false;
    pos += token.length;
    return true;
  }
  function expect(token: string) {
    if (!take(token)) fail(`Expected '${token}'`);
  }
  function identifier(): string {
    whitespace();
    const match = /^[a-zA-Z_$][\w$]*/.exec(source.slice(pos));
    if (!match) return fail('Expected CSG identifier');
    pos += match[0].length;
    return match[0];
  }
  function value(depth = 0): CsgValue {
    if (depth > MAX_DEPTH) fail('CSG value nesting limit exceeded');
    whitespace();
    if (take('[')) {
      const values: CsgValue[] = [];
      if (!take(']')) {
        do {
          values.push(value(depth + 1));
        } while (take(','));
        expect(']');
      }
      return values;
    }
    if (source[pos] === '"') {
      const start = pos++;
      while (pos < source.length) {
        if (source[pos] === '\\') {
          pos += 2;
          continue;
        }
        if (source[pos++] === '"') {
          try {
            return JSON.parse(source.slice(start, pos)) as string;
          } catch {
            return fail('Invalid CSG string');
          }
        }
      }
      return fail('Unterminated CSG string');
    }
    const number = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/.exec(source.slice(pos));
    if (number) {
      pos += number[0].length;
      const result = Number(number[0]);
      if (!Number.isFinite(result)) fail('Non-finite CSG number');
      return result;
    }
    const name = identifier();
    if (name === 'true') return true;
    if (name === 'false') return false;
    if (name === 'undef') return null;
    return fail(`Unsupported CSG value '${name}'`);
  }
  function statements(depth: number): CsgNode[] {
    if (depth > MAX_DEPTH) fail('CSG tree nesting limit exceeded');
    const result: CsgNode[] = [];
    whitespace();
    while (pos < source.length && source[pos] !== '}') {
      if (++nodes > MAX_NODES) fail('CSG node limit exceeded');
      let modifier = '';
      while ('%#*!'.includes(source[pos]) && pos < source.length) modifier += source[pos++];
      const name = identifier();
      expect('(');
      const args: Record<string, CsgValue> = Object.create(null);
      if (!take(')')) {
        let positional = 0;
        do {
          whitespace();
          const named = /^[a-zA-Z_$][\w$]*\s*=/.test(source.slice(pos));
          const key = named ? identifier() : `$${positional++}`;
          if (named) expect('=');
          if (Object.prototype.hasOwnProperty.call(args, key)) fail(`Duplicate argument '${key}'`);
          args[key] = value();
        } while (take(','));
        expect(')');
      }
      const block = take('{');
      const children = block ? statements(depth + 1) : [];
      expect(block ? '}' : ';');
      result.push({ name, args, children, modifier });
      whitespace();
    }
    return result;
  }
  const result = statements(0);
  whitespace();
  if (pos !== source.length) fail('Unexpected trailing CSG input');
  return result;
}
