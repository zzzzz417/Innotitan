export function getMobileProjectLabel(path: string): string {
  const segments = path.split('/').filter(Boolean);
  const filename = segments[segments.length - 1] ?? path;
  const stem = filename.replace(/\.scad$/i, '');

  if (/^main$/i.test(stem) && segments.length > 1) {
    return segments[segments.length - 2] ?? stem;
  }

  return stem || filename;
}
