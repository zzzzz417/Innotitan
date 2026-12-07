import { useStore } from 'zustand';
import { createStore } from 'zustand/vanilla';
import type { ProjectStore, ProjectStoreState, ProjectFile } from './projectTypes';
import { DEFAULT_TAB_NAME, DEFAULT_OPENSCAD_CODE } from './workspaceFactories';
import { createRandomId } from '../utils/randomId';

// ============================================================================
// Initial state
// ============================================================================

function createInitialProjectState(): ProjectStoreState {
  return {
    projectRoot: null,
    files: {},
    renderTargetPath: null,
    previewTargetPaths: [],
    contentVersion: 0,
    emptyFolders: [],
  };
}

function createProjectFile(
  content: string,
  options?: { id?: string; isVirtual?: boolean; isDirty?: boolean }
): ProjectFile {
  return {
    id: options?.id ?? createRandomId(),
    content,
    savedContent: content,
    isDirty: options?.isDirty ?? false,
    isVirtual: options?.isVirtual ?? false,
    customizerBaseContent: content,
  };
}

function dedupeExistingPreviewTargets(
  previewTargetPaths: string[],
  files: Record<string, ProjectFile>
): string[] {
  const result: string[] = [];
  for (const path of previewTargetPaths) {
    if (path in files && !result.includes(path)) {
      result.push(path);
    }
  }
  return result;
}

// ============================================================================
// Helpers
// ============================================================================

/**
 * Walk up the parent chain from a removed file path, returning ancestor folder
 * paths that have no remaining children (files or tracked empty sub-folders).
 */
export function computeOrphanedAncestors(
  removedPath: string,
  files: Record<string, ProjectFile>,
  emptyFolders: string[]
): string[] {
  const added: string[] = [];
  let dir = removedPath.includes('/') ? removedPath.substring(0, removedPath.lastIndexOf('/')) : '';
  while (dir) {
    const prefix = dir + '/';
    const hasFiles = Object.keys(files).some((p) => p.startsWith(prefix));
    const hasSubFolders = emptyFolders.some((f) => f.startsWith(prefix) && f !== dir);
    const alsoAdded = added.some((a) => a.startsWith(prefix));
    if (hasFiles || hasSubFolders || alsoAdded) break;
    if (!emptyFolders.includes(dir)) added.push(dir);
    dir = dir.includes('/') ? dir.substring(0, dir.lastIndexOf('/')) : '';
  }
  return added;
}

// ============================================================================
// Store
// ============================================================================

export function createProjectStore(initialState?: ProjectStoreState) {
  return createStore<ProjectStore>()((set, get) => ({
    ...(initialState ?? createInitialProjectState()),

    openProject: (root, files, renderTargetPath, fileIds) => {
      const projectFiles: Record<string, ProjectFile> = {};
      for (const [path, content] of Object.entries(files)) {
        projectFiles[path] = createProjectFile(content, {
          id: fileIds?.[path],
          isVirtual: root === null,
        });
      }

      set({
        projectRoot: root,
        files: projectFiles,
        renderTargetPath,
        previewTargetPaths: renderTargetPath in projectFiles ? [renderTargetPath] : [],
        contentVersion: get().contentVersion + 1,
        emptyFolders: [],
      });
    },

    addFile: (relativePath, content, options) => {
      const state = get();
      if (relativePath in state.files) return;

      const isVirtual = options?.isVirtual ?? state.projectRoot === null;
      // Remove any empty folder ancestors that this file now makes non-empty
      const newEmptyFolders = state.emptyFolders.filter((f) => !relativePath.startsWith(f + '/'));
      set({
        files: {
          ...state.files,
          [relativePath]: {
            ...createProjectFile(content, {
              isVirtual,
              isDirty: true,
            }),
            locallyModifiedAt: Date.now(),
          },
        },
        emptyFolders: newEmptyFolders,
        contentVersion: state.contentVersion + 1,
      });
    },

    addFiles: (files, fileIds) => {
      const state = get();
      const paths = Object.keys(files);
      if (paths.some((path) => path in state.files))
        throw new Error('Imported file already exists');
      const additions = Object.fromEntries(
        Object.entries(files).map(([path, content]) => [
          path,
          {
            ...createProjectFile(content, { id: fileIds[path], isVirtual: true, isDirty: true }),
            locallyModifiedAt: Date.now(),
          },
        ])
      );
      set({
        files: { ...state.files, ...additions },
        emptyFolders: state.emptyFolders.filter(
          (dir) => !paths.some((p) => p.startsWith(dir + '/'))
        ),
        contentVersion: state.contentVersion + 1,
      });
    },

    updateFileContent: (relativePath, content) => {
      const state = get();
      const file = state.files[relativePath];
      if (!file || file.content === content) return;

      set({
        files: {
          ...state.files,
          [relativePath]: {
            ...file,
            content,
            locallyModifiedAt: Date.now(),
            isDirty: content !== file.savedContent,
          },
        },
        contentVersion: state.contentVersion + 1,
      });
    },

    markFileSaved: (relativePath, savedContent) => {
      const state = get();
      const file = state.files[relativePath];
      if (!file) return;

      const nextSavedContent = savedContent ?? file.content;
      set({
        files: {
          ...state.files,
          [relativePath]: {
            ...file,
            savedContent: nextSavedContent,
            isDirty: file.content !== nextSavedContent,
          },
        },
      });
    },

    removeFile: (relativePath) => {
      const state = get();
      if (!(relativePath in state.files)) return;

      const rest = { ...state.files };
      delete rest[relativePath];
      const updates: Partial<ProjectStoreState> = {
        files: rest,
        contentVersion: state.contentVersion + 1,
      };

      // If we removed the render target, promote another file
      if (state.renderTargetPath === relativePath) {
        const remaining = Object.keys(rest);
        updates.renderTargetPath = remaining.length > 0 ? remaining[0] : null;
      }

      const nextPreviewTargets = state.previewTargetPaths.filter((path) => path !== relativePath);
      if (
        updates.renderTargetPath &&
        state.renderTargetPath === relativePath &&
        nextPreviewTargets.length === 0
      ) {
        nextPreviewTargets.push(updates.renderTargetPath);
      }
      updates.previewTargetPaths = nextPreviewTargets;

      // Persist parent folders that just became empty
      const orphaned = computeOrphanedAncestors(relativePath, rest, state.emptyFolders);
      if (orphaned.length > 0) {
        updates.emptyFolders = [...state.emptyFolders, ...orphaned];
      }

      set(updates);
    },

    renameFile: (oldPath, newPath) => {
      const state = get();
      if (!(oldPath in state.files) || newPath in state.files) return;

      const rest = { ...state.files };
      const file = rest[oldPath];
      delete rest[oldPath];
      rest[newPath] = { ...file, locallyModifiedAt: Date.now() };

      const updates: Partial<ProjectStoreState> = {
        files: rest,
        contentVersion: state.contentVersion + 1,
      };
      if (state.renderTargetPath === oldPath) {
        updates.renderTargetPath = newPath;
      }
      updates.previewTargetPaths = state.previewTargetPaths.map((path) =>
        path === oldPath ? newPath : path
      );
      set(updates);
    },

    setRenderTarget: (relativePath) => {
      const state = get();
      if (!(relativePath in state.files)) return;
      set({
        renderTargetPath: relativePath,
        previewTargetPaths: [relativePath],
        contentVersion: state.contentVersion + 1,
      });
    },

    addPreviewTarget: (relativePath) => {
      const state = get();
      if (!(relativePath in state.files) || state.previewTargetPaths.includes(relativePath)) {
        return;
      }
      set({
        previewTargetPaths: [...state.previewTargetPaths, relativePath],
        contentVersion: state.contentVersion + 1,
      });
    },

    removePreviewTarget: (relativePath) => {
      const state = get();
      if (
        !state.previewTargetPaths.includes(relativePath) ||
        state.previewTargetPaths.length <= 1
      ) {
        return;
      }
      set({
        previewTargetPaths: state.previewTargetPaths.filter((path) => path !== relativePath),
        contentVersion: state.contentVersion + 1,
      });
    },

    revertFile: (relativePath) => {
      const state = get();
      const file = state.files[relativePath];
      if (!file || !file.isDirty) return;

      set({
        files: {
          ...state.files,
          [relativePath]: {
            ...file,
            content: file.savedContent,
            locallyModifiedAt: Date.now(),
            isDirty: false,
          },
        },
        contentVersion: state.contentVersion + 1,
      });
    },

    setCustomizerBase: (relativePath, content) => {
      const state = get();
      const file = state.files[relativePath];
      if (!file) return;

      set({
        files: {
          ...state.files,
          [relativePath]: {
            ...file,
            customizerBaseContent: content,
          },
        },
      });
    },

    resetProject: () => {
      set(createInitialProjectState());
    },

    resetToUntitledProject: () => {
      set({
        projectRoot: null,
        files: {
          [DEFAULT_TAB_NAME]: createProjectFile(DEFAULT_OPENSCAD_CODE, { isVirtual: true }),
        },
        renderTargetPath: DEFAULT_TAB_NAME,
        previewTargetPaths: [DEFAULT_TAB_NAME],
        contentVersion: get().contentVersion + 1,
        emptyFolders: [],
      });
    },

    moveFolder: (oldFolderPath, newFolderPath) => {
      // Guard: no-op if same path or destination is a descendant of source
      if (newFolderPath === oldFolderPath) return;
      if (newFolderPath.startsWith(oldFolderPath + '/')) return;

      const state = get();
      const prefix = oldFolderPath + '/';
      const newFiles: typeof state.files = {};

      for (const [path, file] of Object.entries(state.files)) {
        if (path.startsWith(prefix)) {
          const newPath = newFolderPath + '/' + path.slice(prefix.length);
          newFiles[newPath] = file;
        } else {
          newFiles[path] = file;
        }
      }

      let newRenderTargetPath = state.renderTargetPath;
      if (state.renderTargetPath?.startsWith(prefix)) {
        newRenderTargetPath = newFolderPath + '/' + state.renderTargetPath.slice(prefix.length);
      }

      const newPreviewTargetPaths = state.previewTargetPaths.map((path) =>
        path.startsWith(prefix) ? newFolderPath + '/' + path.slice(prefix.length) : path
      );

      // Remap emptyFolders under the moved folder
      const newEmptyFolders = state.emptyFolders.map((f) => {
        if (f === oldFolderPath) return newFolderPath;
        if (f.startsWith(prefix)) return newFolderPath + '/' + f.slice(prefix.length);
        return f;
      });

      set({
        files: newFiles,
        renderTargetPath: newRenderTargetPath,
        previewTargetPaths: dedupeExistingPreviewTargets(newPreviewTargetPaths, newFiles),
        emptyFolders: newEmptyFolders,
        contentVersion: state.contentVersion + 1,
      });
    },

    addFolder: (relativePath) => {
      const state = get();
      // No-op if folder already has files underneath
      const prefix = relativePath + '/';
      if (Object.keys(state.files).some((p) => p.startsWith(prefix))) return;
      // No-op if already tracked
      if (state.emptyFolders.includes(relativePath)) return;
      set({ emptyFolders: [...state.emptyFolders, relativePath] });
    },

    removeFolder: (folderPath) => {
      const state = get();
      const prefix = folderPath + '/';

      // Remove all files under this folder
      const newFiles = { ...state.files };
      for (const path of Object.keys(newFiles)) {
        if (path.startsWith(prefix)) {
          delete newFiles[path];
        }
      }

      // Remove this folder and any sub-folders from emptyFolders
      const newEmptyFolders = state.emptyFolders.filter(
        (f) => f !== folderPath && !f.startsWith(prefix)
      );

      // Handle render target
      let newRenderTarget = state.renderTargetPath;
      if (newRenderTarget && newRenderTarget.startsWith(prefix)) {
        const remaining = Object.keys(newFiles);
        newRenderTarget = remaining.length > 0 ? remaining[0] : null;
      }

      const newPreviewTargets = state.previewTargetPaths.filter((path) => !path.startsWith(prefix));
      if (newRenderTarget && newPreviewTargets.length === 0) {
        newPreviewTargets.push(newRenderTarget);
      }

      set({
        files: newFiles,
        emptyFolders: newEmptyFolders,
        renderTargetPath: newRenderTarget,
        previewTargetPaths: dedupeExistingPreviewTargets(newPreviewTargets, newFiles),
        contentVersion: state.contentVersion + 1,
      });
    },
  }));
}

// ============================================================================
// Singleton instance + React hook
// ============================================================================

const projectStoreInstance = createProjectStore();

export function getProjectState(): ProjectStoreState {
  return projectStoreInstance.getState();
}

export function getProjectStore() {
  return projectStoreInstance;
}

export function useProjectStore<T>(selector: (state: ProjectStore) => T): T {
  return useStore(projectStoreInstance, selector);
}

// ============================================================================
// Derived helpers (pure functions over state)
// ============================================================================

/**
 * Get all project files as a `Record<string, string>` suitable for the WASM
 * worker's `auxiliaryFiles` parameter. Excludes the render target since that
 * file is sent as the primary input.
 */
export function getAuxiliaryFilesForRender(
  state: ProjectStoreState,
  renderTargetPath = state.renderTargetPath
): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [path, file] of Object.entries(state.files)) {
    if (path !== renderTargetPath) {
      result[path] = file.content;
    }
  }
  return result;
}

/**
 * Get the content of the current render target file, or null if none is set.
 */
export function getRenderTargetContent(
  state: ProjectStoreState,
  renderTargetPath = state.renderTargetPath
): string | null {
  if (!renderTargetPath) return null;
  return state.files[renderTargetPath]?.content ?? null;
}

/**
 * List all file paths in the project, sorted alphabetically.
 */
export function listProjectFiles(state: ProjectStoreState): string[] {
  return Object.keys(state.files).sort((a, b) => a.localeCompare(b));
}

/**
 * Derive the working directory from the project root.
 * For desktop projects this is the projectRoot itself.
 * For web (projectRoot === null) this returns null.
 */
export function getProjectWorkingDirectory(state: ProjectStoreState): string | null {
  return state.projectRoot;
}
