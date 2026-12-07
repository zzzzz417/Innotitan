export type NewScadEntryKind = 'file' | 'project';

const NEW_PROJECT_STEM = 'new_project';

function normalizeProjectDisplayName(name: string): string {
  return name
    .trim()
    .replace(/\.scad$/i, '')
    .toLowerCase();
}

export function getUniqueNewProjectDisplayName(existingNames: Iterable<string>): string {
  const occupied = new Set([...existingNames].map(normalizeProjectDisplayName));

  let suffix = 0;
  let name = NEW_PROJECT_STEM;
  while (occupied.has(name)) {
    suffix += 1;
    name = `${NEW_PROJECT_STEM}_${suffix}`;
  }

  return name;
}

export function getUniqueNewScadEntryPath(
  existingPaths: Iterable<string>,
  parentDir: string,
  kind: NewScadEntryKind = 'file'
): string {
  const occupied = new Set(existingPaths);
  const prefix = parentDir ? `${parentDir}/` : '';
  const stem = kind === 'project' ? NEW_PROJECT_STEM : 'new_file';

  let suffix = 0;
  let path = `${prefix}${stem}.scad`;
  while (occupied.has(path)) {
    suffix += 1;
    path = `${prefix}${stem}_${suffix}.scad`;
  }

  return path;
}
