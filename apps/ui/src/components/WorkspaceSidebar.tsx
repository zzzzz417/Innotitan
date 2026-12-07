import { FileTreePanel } from './FileTree';

interface WorkspaceSidebarProps {
  activeTabId?: string;
  activeFilePath: string | null;
  onCreateProject?: () => void | Promise<unknown>;
  onProjectClick?: (path: string) => void;
  onNewConversation?: () => void;
  onLoadConversation?: (conversationId: string) => void;
  onFileClick: (path: string) => void;
  onRenameFile: (oldPath: string, newName: string) => void;
  onDeleteFile: (path: string) => void;
  onDeleteProject?: (path: string) => void | Promise<void>;
  onPreviewProjectVersion?: (version: {
    sourceCode: string;
    inputPath: string;
    displayTargetPath: string;
    files: Record<string, string>;
  }) => void | Promise<void>;
  onDeleteFolder: (path: string) => void;
  onSetRenderTarget: (path: string) => void;
  onCreateFile: (parentDir: string) => Promise<string>;
  onCreateFolder: (parentDir: string, folderName: string) => Promise<void>;
  onMoveItem: (sourcePath: string, destFolderPath: string, isFolder: boolean) => void;
  onAddExternalFiles: (files: Record<string, string>, targetFolderPath: string) => void;
  collapsed: boolean;
  onToggleCollapse: () => void;
  width: number;
}

export function WorkspaceSidebar({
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
}: WorkspaceSidebarProps) {
  return (
    <div className="workspace-under-header flex h-full min-h-0">
      <FileTreePanel
        activeFilePath={activeFilePath}
        onFileClick={onFileClick}
        onRenameFile={onRenameFile}
        onDeleteFile={onDeleteFile}
        onDeleteFolder={onDeleteFolder}
        onSetRenderTarget={onSetRenderTarget}
        onCreateFile={onCreateFile}
        onCreateFolder={onCreateFolder}
        onMoveItem={onMoveItem}
        onAddExternalFiles={onAddExternalFiles}
        collapsed={collapsed}
        onToggleCollapse={onToggleCollapse}
        width={width}
      />
    </div>
  );
}
