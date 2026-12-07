import { getProjectState } from '../stores/projectStore';
import { getProjectDisplayName } from '../stores/projectMetadataStore';

function safeFilenameStem(value: string): string {
  const stem = [...value]
    .map((character) => {
      const code = character.charCodeAt(0);
      return /[<>:"/\\|?*]/.test(character) || code < 0x20 || code === 0x7f ? '_' : character;
    })
    .join('')
    .replace(/[. ]+$/g, '')
    .trim()
    .slice(0, 100);
  if (!stem) return 'export';
  return /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(stem) ? `_${stem}` : stem;
}

/**
 * Derive an export filename from the current render target's project name.
 * Falls back to the render target's base name when the project has no explicit name.
 * Falls back to 'export' when no render target is set.
 *
 * @example
 * // projectName = '行星齿轮箱'             → '行星齿轮箱.stl'
 * // renderTargetPath = 'parts/gear.scad' → 'gear.stl'
 * // renderTargetPath = null              → 'export.stl'
 */
export function getExportFilename(ext: string): string {
  const state = getProjectState();
  const rtPath = state.renderTargetPath;
  if (rtPath) {
    const projectFileId = state.files[rtPath]?.id ?? null;
    const projectName = getProjectDisplayName(projectFileId, rtPath);
    if (projectName) return `${safeFilenameStem(projectName)}.${ext}`;
  }
  return `export.${ext}`;
}
