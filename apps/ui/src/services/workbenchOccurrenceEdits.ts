export interface WorkbenchSourceRange {
  start: number;
  end: number;
  source: string;
}
export type WorkbenchEditScope = {
  kind: 'module' | 'iteration';
  target: WorkbenchSourceRange;
  container: WorkbenchSourceRange;
  condition?: string;
};
export interface WorkbenchOccurrenceEdit {
  range: WorkbenchSourceRange;
  replacement: string;
  scopes: WorkbenchEditScope[];
}

/** Project edits outward through evaluated occurrences. Module definitions are
 * specialized beside their original declaration to retain lexical scope;
 * only the selected call is redirected. Arrays use an iteration guard. Combining
 * edits here is essential: multiple hidden siblings can share one source range. */
export function applyWorkbenchOccurrenceEdits(
  source: string,
  edits: WorkbenchOccurrenceEdit[]
): string {
  let specialization = 0;
  function project(
    items: WorkbenchOccurrenceEdit[]
  ): Array<{ range: WorkbenchSourceRange; replacement: string }> {
    const patches = items.filter((edit) => !edit.scopes.length);
    const groups = new Map<string, WorkbenchOccurrenceEdit[]>();
    for (const edit of items.filter((item) => item.scopes.length)) {
      const scope = edit.scopes[0];
      const key = `${scope.kind}:${scope.target.start}:${scope.target.end}`;
      const group = groups.get(key) ?? [];
      group.push(edit);
      groups.set(key, group);
    }
    const result = patches.map(({ range, replacement }) => ({ range, replacement }));
    for (const group of groups.values()) {
      const scope = group[0].scopes[0];
      if (scope.kind === 'module') {
        const inner = project(group.map((edit) => ({ ...edit, scopes: edit.scopes.slice(1) })));
        const within = inner.filter(
          ({ range }) => range.start >= scope.container.start && range.end <= scope.container.end
        );
        const outside = inner.filter((patch) => !within.includes(patch));
        const definition = apply(scope.container, within);
        const originalName = definition.match(/^module\s+([\w$]+)/)?.[1];
        if (!originalName) throw new Error('Missing module name');
        const baseName = originalName.replace(/^__workbench_\d+_/, '');
        let name: string;
        do {
          name = `__workbench_${++specialization}_${baseName}`;
        } while (source.includes(name));
        const specialized = definition.replace(/^(module\s+)[\w$]+/, `$1${name}`);
        result.push(
          ...outside,
          {
            range: { start: scope.container.end, end: scope.container.end, source: '' },
            replacement: `\n${specialized}\n`,
          },
          {
            range: scope.target,
            replacement: scope.target.source.replace(/^[\w$]+(?=\s*\()/, name),
          }
        );
      } else {
        const branches = new Map<string, WorkbenchOccurrenceEdit[]>();
        for (const edit of group) {
          const condition = edit.scopes[0].condition!;
          const branch = branches.get(condition) ?? [];
          branch.push({ ...edit, scopes: edit.scopes.slice(1) });
          branches.set(condition, branch);
        }
        let body = scope.container.source;
        for (const [condition, branch] of [...branches].reverse()) {
          body = `if (${condition}) { ${apply(scope.container, project(branch))} } else { ${body} }`;
        }
        result.push({ range: scope.target, replacement: `{ /* @workbench-instance */ ${body} }` });
      }
    }
    return result;
  }
  function apply(
    container: WorkbenchSourceRange,
    patches: Array<{ range: WorkbenchSourceRange; replacement: string }>
  ): string {
    let result = container.source;
    let boundary = container.end;
    for (const { range, replacement } of patches.sort((a, b) => b.range.start - a.range.start)) {
      if (
        range.start < container.start ||
        range.end > boundary ||
        source.slice(range.start, range.end) !== range.source
      )
        throw new Error('Stale or overlapping workbench edit');
      result =
        result.slice(0, range.start - container.start) +
        replacement +
        result.slice(range.end - container.start);
      boundary = range.start;
    }
    return result;
  }
  try {
    return apply({ start: 0, end: source.length, source }, project(edits));
  } catch {
    return source;
  }
}
