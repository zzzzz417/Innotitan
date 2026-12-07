const LEGACY_DEFAULT_OPENSCAD_CODE = '// Type your OpenSCAD code here\ncube([10, 10, 10]);';
export const DEFAULT_OPENSCAD_CODE = `// Adjustable starter model
width = 30; // [10:1:100]
depth = 30; // [10:1:100]
height = 20; // [5:1:80]

cube([width, depth, height]);`;

function normalizeStarterSource(value: string): string {
  return value.replace(/\r\n?/g, '\n').trim();
}

/**
 * Return whether a file still contains only the editor's disposable starter source. Whitespace and
 * line-ending changes do not make the starter user-authored, but any semantic source change does.
 */
export function isUntouchedOpenScadStarterSource(value: string): boolean {
  const normalized = normalizeStarterSource(value);
  return (
    normalized.length === 0 ||
    normalized === DEFAULT_OPENSCAD_CODE ||
    normalized === LEGACY_DEFAULT_OPENSCAD_CODE
  );
}

export function isGenericStarterName(name: string): boolean {
  return /^(main|new_project(?:_\d+)?)$/i.test(name);
}
