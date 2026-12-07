export const PROJECT_SYNC_KEY_PREFIX = 'innocad_project_';

export function getProjectClientSyncKey(fileId: string): string {
  const safeId = fileId.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 108);
  if (safeId) return `${PROJECT_SYNC_KEY_PREFIX}${safeId}`;
  let hash = 2166136261;
  for (const character of fileId) {
    hash ^= character.charCodeAt(0);
    hash = Math.imul(hash, 16777619);
  }
  return `${PROJECT_SYNC_KEY_PREFIX}id_${(hash >>> 0).toString(36)}`;
}

/** Only the established Web conversation formats carry a project-file identity. */
export function projectFileIdFromConversationId(conversationId: string): string | null {
  const encoded = conversationId.startsWith('web-file-conv:')
    ? conversationId.slice('web-file-conv:'.length)
    : /^web-project-conv:([^:]+):.+$/.exec(conversationId)?.[1];
  if (!encoded) return null;
  try {
    const fileId = decodeURIComponent(encoded);
    return fileId.length > 0 && fileId.length <= 128 ? fileId : null;
  } catch {
    return null;
  }
}
