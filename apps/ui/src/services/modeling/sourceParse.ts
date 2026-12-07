import type { Tree } from 'web-tree-sitter';
import { parse } from '../../utils/formatter/parser';

/** Index just past a comment, string or identifier starting at `at`, else `at`. */
function skipToken(source: string, at: number): number {
  if (source.startsWith('//', at)) {
    const end = source.indexOf('\n', at);
    return end < 0 ? source.length : end;
  }
  if (source.startsWith('/*', at)) {
    const end = source.indexOf('*/', at + 2);
    return end < 0 ? source.length : end + 2;
  }
  if (source[at] === '"') {
    let index = at + 1;
    while (index < source.length && source[index] !== '"') index += source[index] === '\\' ? 2 : 1;
    return index + 1;
  }
  return at;
}

function skipBlank(source: string, at: number): number {
  let index = at;
  for (;;) {
    while (/\s/.test(source[index] ?? '')) index += 1;
    const next = skipToken(source, index);
    if (next === index || source[index] === '"') return index;
    index = next;
  }
}

/**
 * tree-sitter-openscad 0.5.1 only accepts an expression after a comprehension `let (...)`, so
 * valid OpenSCAD such as `[for (i = r) let (t = f(i)) for (p = s) g(p, t)]` parses with errors.
 * `let (...) for|if|each` can only occur inside a comprehension, where `for (...)` has the same
 * syntactic shape. Swapping the keyword keeps every byte offset, so node positions still address
 * the original source. It is for structure only: the indexers never evaluate comprehensions,
 * and rendering always uses the original source.
 */
export function rewriteComprehensionLets(source: string): string {
  let result = source;
  let index = 0;
  while (index < source.length) {
    const skipped = skipToken(source, index);
    if (skipped !== index) {
      index = skipped;
      continue;
    }
    const isWordStart = !/[\w$]/.test(source[index - 1] ?? '');
    if (!isWordStart || !source.startsWith('let', index) || /[\w$]/.test(source[index + 3] ?? '')) {
      index += 1;
      continue;
    }
    let cursor = skipBlank(source, index + 3);
    if (source[cursor] !== '(') {
      index += 3;
      continue;
    }
    let depth = 0;
    for (; cursor < source.length; cursor += 1) {
      const next = skipToken(source, cursor);
      if (next !== cursor) {
        cursor = next - 1;
        continue;
      }
      if (source[cursor] === '(') depth += 1;
      else if (source[cursor] === ')' && --depth === 0) break;
    }
    const after = skipBlank(source, cursor + 1);
    if (/^(?:for|if|each)(?![\w$])/.test(source.slice(after, after + 5)))
      result = `${result.slice(0, index)}for${result.slice(index + 3)}`;
    index += 3;
  }
  return result;
}

/** Parse model source for structural indexing, working around the comprehension `let` gap. */
export function parseModelSource(source: string): Tree | null {
  const tree = parse(source);
  if (!tree?.rootNode.hasError) return tree;
  const rewritten = rewriteComprehensionLets(source);
  if (rewritten === source) return tree;
  const retry = parse(rewritten);
  if (!retry || retry.rootNode.hasError) {
    retry?.delete();
    return tree;
  }
  tree.delete();
  return retry;
}
