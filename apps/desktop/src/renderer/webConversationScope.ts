import type { WorkspaceTab } from '@ui/stores/workspaceTypes';

const WEB_FILE_IDS_STORAGE_KEY = 'innocad-web-file-ids-v1';

function encodeConversationPart(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`
  );
}

function readFileIdMap(): Record<string, string> {
  if (typeof window === 'undefined') return {};

  try {
    const raw = window.localStorage.getItem(WEB_FILE_IDS_STORAGE_KEY);
    if (!raw) return {};

    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {};

    return Object.fromEntries(
      Object.entries(parsed).filter(
        (entry): entry is [string, string] =>
          typeof entry[0] === 'string' && typeof entry[1] === 'string'
      )
    );
  } catch {
    return {};
  }
}

function getProjectScopeKey(tab: WorkspaceTab, projectRoot: string | null): string {
  if (projectRoot) return `root:${projectRoot}`;
  if (tab.filePath) return `file:${tab.filePath}`;
  return 'web';
}

function getFileStorageKey(tab: WorkspaceTab, projectRoot: string | null): string {
  return `${getProjectScopeKey(tab, projectRoot)}:${tab.projectPath}`;
}

function buildScopedConversationId(scopeKey: string, fileKey: string): string {
  return `web-file-conv:${encodeConversationPart(scopeKey)}:${encodeConversationPart(fileKey)}`;
}

export function getWebFileConversationId(fileId: string | null): string | null {
  if (!fileId) return null;
  return `web-file-conv:${encodeConversationPart(fileId)}`;
}

export function getLegacyWebFileConversationIds(
  tab: WorkspaceTab | null,
  projectRoot: string | null
): string[] {
  if (!tab?.projectPath) return [];

  const scopeKey = getProjectScopeKey(tab, projectRoot);
  const mappedFileId = readFileIdMap()[getFileStorageKey(tab, projectRoot)];
  const candidates = [
    mappedFileId ? buildScopedConversationId(scopeKey, mappedFileId) : null,
    buildScopedConversationId(scopeKey, tab.projectPath),
  ];

  return candidates.filter(
    (candidate, index): candidate is string =>
      Boolean(candidate) && candidates.indexOf(candidate) === index
  );
}
