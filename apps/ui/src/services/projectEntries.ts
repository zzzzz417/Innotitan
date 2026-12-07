/** Generated machining meshes are dependencies, never standalone projects. */
export function isGeneratedProjectLibrary(path: string, content: string): boolean {
  return (
    path.split('/').pop() === 'imported_geometry.scad' &&
    content.startsWith(
      '// Generated mesh data; edit main.scad machining operations, not vertex arrays.'
    )
  );
}

export function listProjectEntryPaths(
  files: Record<string, { id?: string; content?: string }>
): string[] {
  const ids = new Set<string>();
  return Object.keys(files).filter((path) => {
    const file = files[path];
    if (
      !path.toLowerCase().endsWith('.scad') ||
      isGeneratedProjectLibrary(path, file.content ?? '')
    )
      return false;
    if (file.id && ids.has(file.id)) return false;
    if (file.id) ids.add(file.id);
    return true;
  });
}

/** A package's folder distinguishes its entry from other files named main.scad. */
export function importedProjectName(path: string): string | null {
  const parts = path.split('/');
  if (parts.length < 2 || parts[parts.length - 1]?.toLowerCase() !== 'main.scad') return null;
  const folder = parts[parts.length - 2];
  return folder.startsWith('import-') ? folder.slice('import-'.length) : null;
}
