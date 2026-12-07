import { useState, useCallback } from 'react';
import { TbChevronRight, TbLayoutSidebarLeftCollapse, TbPlus } from 'react-icons/tb';
import { FileTree } from './FileTree';
import { useProjectStore } from '../../stores/projectStore';
import { t } from '../../i18n';
import { IconButton } from '../ui';

interface FileTreePanelProps {
  activeFilePath: string | null;
  onFileClick: (path: string) => void;
  onRenameFile: (oldPath: string, newName: string) => void;
  onDeleteFile: (path: string) => void;
  onDeleteFolder: (path: string) => void;
  onSetRenderTarget: (path: string) => void;
  onCreateFile: (parentDir: string) => Promise<string>;
  onCreateFolder: (parentDir: string, folderName: string) => Promise<void>;
  onMoveItem: (sourcePath: string, destFolderPath: string, isFolder: boolean) => void;
  onAddExternalFiles: (files: Record<string, string>, targetFolderPath: string) => void;
  collapsed: boolean;
  onToggleCollapse: () => void;
  width: number;
  embedded?: boolean;
}

export function FileTreePanel({
  activeFilePath,
  onFileClick,
  onRenameFile,
  onDeleteFile,
  onDeleteFolder,
  onSetRenderTarget,
  onCreateFile,
  onCreateFolder,
  onMoveItem,
  onAddExternalFiles,
  collapsed,
  onToggleCollapse,
  width,
  embedded = false,
}: FileTreePanelProps) {
  const projectRoot = useProjectStore((s) => s.projectRoot);
  const folderName = projectRoot
    ? (projectRoot.split('/').filter(Boolean).pop() ?? t('fileTree.files'))
    : t('fileTree.files');
  const [pendingRenameFile, setPendingRenameFile] = useState<string | null>(null);

  // Track which folders the user has explicitly expanded. All folders start
  // collapsed so large directory trees don't overwhelm the sidebar.
  const [expandedFolders, setExpandedFolders] = useState<Set<string>>(new Set());

  const toggleFolder = useCallback((path: string) => {
    setExpandedFolders((prev) => {
      const next = new Set(prev);
      if (next.has(path)) {
        next.delete(path);
      } else {
        next.add(path);
      }
      return next;
    });
  }, []);

  /** Expand a folder and all its ancestor folders. */
  const expandPathAncestors = useCallback((path: string) => {
    setExpandedFolders((prev) => {
      const next = new Set(prev);
      const parts = path.split('/');
      for (let i = 1; i < parts.length; i++) {
        next.add(parts.slice(0, i).join('/'));
      }
      return next;
    });
  }, []);

  const handleCreateFile = useCallback(
    async (parentDir: string) => {
      const newPath = await onCreateFile(parentDir);
      if (parentDir) expandPathAncestors(newPath);
      onSetRenderTarget(newPath);
      setPendingRenameFile(newPath);
    },
    [onCreateFile, onSetRenderTarget, expandPathAncestors]
  );

  const handleCreateFolder = useCallback(
    async (parentDir: string, folderName: string) => {
      await onCreateFolder(parentDir, folderName);
      if (parentDir) expandPathAncestors(parentDir + '/' + folderName);
    },
    [onCreateFolder, expandPathAncestors]
  );

  const handleClearPendingRename = useCallback(() => {
    const createdPath = pendingRenameFile;
    setPendingRenameFile(null);
    if (createdPath) {
      onFileClick(createdPath);
    }
  }, [onFileClick, pendingRenameFile]);

  if (collapsed) {
    return (
      <div
        className="relative z-40 h-full w-0 shrink-0 overflow-visible"
        data-testid="file-tree-collapsed"
      >
        <IconButton
          onClick={onToggleCollapse}
          title={t('fileTree.show')}
          aria-label={t('fileTree.show')}
          className="file-drawer-edge-handle absolute left-0 top-3 flex items-center justify-center border border-l-0"
          style={{
            width: 22,
            height: 40,
            borderRadius: '0 var(--radius-md) var(--radius-md) 0',
            color: 'var(--text-secondary)',
            backgroundColor: 'color-mix(in srgb, var(--bg-elevated) 94%, transparent)',
            borderColor: 'var(--border-primary)',
            boxShadow: '0 8px 20px rgba(68, 54, 35, 0.12)',
          }}
        >
          <TbChevronRight size={15} />
        </IconButton>
      </div>
    );
  }

  return (
    <div
      className="file-drawer-panel relative flex shrink-0 flex-col overflow-hidden"
      style={{
        width: embedded ? '100%' : `${width}px`,
        backgroundColor: 'var(--bg-secondary)',
        borderRight: embedded ? 'none' : '1px solid var(--border-subtle)',
      }}
    >
      <div className="flex h-11 shrink-0 items-center justify-between px-3">
        <span
          className="truncate text-[11px] font-semibold tracking-[0.08em]"
          style={{ color: 'var(--text-tertiary)' }}
          title={projectRoot ?? undefined}
        >
          {folderName}
        </span>
        <div className="flex items-center gap-0.5">
          {/* eslint-disable-next-line no-restricted-syntax -- these icon buttons are embedded in a tab-height header strip; <IconButton> size="sm" (h-7) is too tall */}
          <button
            type="button"
            onClick={() => handleCreateFile('')}
            title={t('fileTree.newFile')}
            className="flex items-center justify-center rounded hover:bg-[var(--bg-elevated)] transition-colors"
            style={{ width: 22, height: 22, color: 'var(--text-secondary)' }}
          >
            <TbPlus size={14} />
          </button>
          {/* eslint-disable-next-line no-restricted-syntax -- same as above */}
          <button
            type="button"
            onClick={onToggleCollapse}
            title={t('fileTree.hide')}
            className="flex items-center justify-center rounded hover:bg-[var(--bg-elevated)] transition-colors"
            style={{ width: 22, height: 22, color: 'var(--text-secondary)' }}
          >
            <TbLayoutSidebarLeftCollapse size={14} />
          </button>
        </div>
      </div>
      <div className="flex-1 overflow-y-auto overflow-x-hidden">
        <FileTree
          activeFilePath={activeFilePath}
          pendingRenameFile={pendingRenameFile}
          expandedFolders={expandedFolders}
          toggleFolder={toggleFolder}
          onFileClick={onFileClick}
          onRenameFile={onRenameFile}
          onDeleteFile={onDeleteFile}
          onDeleteFolder={onDeleteFolder}
          onSetRenderTarget={onSetRenderTarget}
          onCreateFile={handleCreateFile}
          onCreateFolder={handleCreateFolder}
          onClearPendingRename={handleClearPendingRename}
          onMoveItem={onMoveItem}
          onAddExternalFiles={onAddExternalFiles}
        />
      </div>
    </div>
  );
}
