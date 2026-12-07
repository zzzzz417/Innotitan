/** Local synchronization fingerprint; this is not the server's SHA-256 content key. */
export function computeAutoSaveContentHash(
  files: Record<string, string>,
  renderTarget: string | null
): string {
  const normalized = JSON.stringify({
    renderTarget: renderTarget ?? '',
    files: Object.entries(files).sort(([left], [right]) => left.localeCompare(right)),
  });
  let hash = 0;
  for (let i = 0; i < normalized.length; i++) hash = (hash * 31 + normalized.charCodeAt(i)) >>> 0;
  return hash.toString(16).padStart(8, '0');
}
