import { createPortal } from 'react-dom';
import {
  useWorkspaceComposerNavigationHost,
  useWorkspaceProjectHeadingHost,
} from '@ui/contexts/WorkspaceComposerNavigationContext';
import {
  ProjectConversationNavigation,
  type ProjectContextTab,
} from './ProjectConversationNavigation.web';
import { mainOf } from './desktop/projectPaths';
import { revealLabel } from './desktop/viewedFile';
import { isExternalProject, revealProject } from './desktop/workspace';
import { cleanupEmptyProjects } from './emptyProjectCleanup.web';
import { isProjectDeleted } from '@ui/services/projectLifecycle';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  closestCenter,
  DndContext,
  KeyboardSensor,
  PointerSensor,
  type DragEndEvent,
  useSensor,
  useSensors,
} from '@dnd-kit/core';
import { restrictToVerticalAxis } from '@dnd-kit/modifiers';
import {
  sortableKeyboardCoordinates,
  SortableContext,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import * as ContextMenu from '@radix-ui/react-context-menu';
import {
  TbBox,
  TbCheck,
  TbCheckbox,
  TbCloud,
  TbCloudCheck,
  TbCopy,
  TbGripVertical,
  TbLoader2,
  TbPencil,
  TbPlayerPlayFilled,
  TbPlus,
  TbRefresh,
  TbRestore,
  TbTrash,
  TbX,
  TbFolderOpen,
} from 'react-icons/tb';
import { toast } from 'sonner';
import { getProjectStore, useProjectStore } from '@ui/stores/projectStore';
import { formatConversationTimestamp } from '@ui/utils/conversationPresentation';
import { useAuthSession } from '@ui/stores/authStore';
import { isProjectCloudSyncDeferred } from '@ui/stores/projectCloudSyncEligibilityStore';
import {
  getProjectCloudBinding,
  updateProjectCloudBinding,
  useProjectCloudBinding,
  useProjectCloudBindingsRevision,
} from '@ui/stores/cloudWorkspaceStore';
import {
  getProjectDisplayName,
  setProjectDisplayName,
  useProjectMetadataRevision,
  useProjectDisplayName,
} from '@ui/stores/projectMetadataStore';
import {
  CLOUD_PROJECT_STORAGE_CHANGED_EVENT,
  getProjectContent,
  getMyProjectStorageUsage,
  getProjectVersion,
  listProjectVersions,
  listMyProjects,
  updateProjectContent,
  updateProjectMetadata,
} from '@ui/services/cloudProjectService';
import type { AiConversationListItem } from '@ui/types/aiConversation';
import type { CloudProjectListItem, CloudProjectStorageUsage } from '@ui/types/cloudProject';
import { IconButton } from '@ui/components/ui';
import { ConversationListState } from '@ui/components/ConversationListState';
import { useWebProjectThumbnail } from '@ui/components/FileTree/useWebProjectThumbnail';
import { useTheme } from '@ui/contexts/ThemeContext';
import { getPreviewSceneStyle } from '@ui/services/previewSceneConfig';
import { useSettings } from '@ui/stores/settingsStore';
import {
  AI_CONVERSATIONS_CLOUD_PULL_EVENT,
  AI_CONVERSATIONS_CHANGED_EVENT,
  deleteAiConversation,
  listAiConversations,
} from './aiConversationService.web';
import {
  getProjectConversationIdPrefix,
  getProjectConversationScopeKey,
  useActiveProjectConversationId,
} from './projectConversationScope.web';
import { getWebFileConversationId } from './webConversationScope';
import {
  buildProjectFileModelVersions,
  type ProjectFileModelVersion,
} from './projectModelHistory.web';
import { VersionModelThumbnail } from './VersionModelThumbnail.web';
import { listProjectPaths, projectContentActivity } from './projectList.web';
import { getProjectClientSyncKey } from '@ui/services/projectCloudSync';
import {
  moveSidebarOrder,
  readSidebarOrder,
  reconcileSidebarOrder,
  writeSidebarOrder,
} from './sidebarOrder.web';
import {
  getDefaultProjectSortDirection,
  getDefaultProjectSortMode,
  markProjectSortMetadataUpdated,
  readProjectSortDirection,
  readProjectSortMode,
  reconcileProjectSortMetadata,
  resolveProjectCreatedAt,
  sortProjectEntries,
  writeProjectSortDirection,
  writeProjectSortMode,
  type ProjectSortDirection,
  type ProjectSortMode,
  type ProjectSortMetadata,
} from './projectListSort.web';
import { ProjectRailControls } from './ProjectRailControls.web';
import { confirmDialog } from './dialogService.web';
import {
  deleteCloudProjectData,
  deleteLocalProjectData,
  getDeleteProjectDialogCopy,
  getDeleteProjectsDialogCopy,
} from './projectDeletion.web';
import {
  getDeleteConversationDialogCopy,
  getDeleteConversationsDialogCopy,
} from './conversationDeletion.web';
import {
  cloudStorageBreakdownPercent,
  formatCloudStorageBytes,
  shouldShowCloudStorageUsage,
} from './cloudStoragePresentation.web';

interface WorkspaceSidebarProps {
  activeTabId: string;
  activeFilePath: string | null;
  onCreateProject: () => void | Promise<unknown>;
  onProjectClick: (path: string) => void;
  onNewConversation: () => void;
  onLoadConversation: (conversationId: string) => void;
  onFileClick: (path: string) => void;
  onRenameFile: (oldPath: string, newName: string) => void;
  onDeleteFile: (path: string) => void;
  onDeleteProject: (path: string) => void | Promise<void>;
  onPreviewProjectVersion: (version: {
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

const PROJECT_VERSION_PAGE_SIZE = 50;
const CONVERSATIONS_LOADING_DELAY_MS = 400;

function ordersMatch(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((id, index) => id === right[index]);
}

function usePersistentSidebarOrder(
  scopeKey: string,
  availableIds: readonly string[],
  preserveStoredOrderWhenEmpty = false
): readonly [
  string[],
  (activeId: string, overId: string) => void,
  (orderedIds: readonly string[]) => void,
] {
  const [orderedIds, setOrderedIds] = useState(() =>
    reconcileSidebarOrder(availableIds, readSidebarOrder(scopeKey))
  );

  useEffect(() => {
    const stored = readSidebarOrder(scopeKey);
    if (preserveStoredOrderWhenEmpty && availableIds.length === 0 && stored.length > 0) {
      setOrderedIds((current) => (ordersMatch(current, stored) ? current : stored));
      return;
    }
    const next = reconcileSidebarOrder(availableIds, stored);
    writeSidebarOrder(scopeKey, next);
    setOrderedIds((current) => (ordersMatch(current, next) ? current : next));
  }, [availableIds, preserveStoredOrderWhenEmpty, scopeKey]);

  const moveItem = useCallback(
    (activeId: string, overId: string) => {
      setOrderedIds((current) => {
        const reconciled = reconcileSidebarOrder(availableIds, current);
        const next = moveSidebarOrder(reconciled, activeId, overId);
        writeSidebarOrder(scopeKey, next);
        return next;
      });
    },
    [availableIds, scopeKey]
  );

  const replaceOrder = useCallback(
    (nextIds: readonly string[]) => {
      const next = reconcileSidebarOrder(availableIds, nextIds);
      writeSidebarOrder(scopeKey, next);
      setOrderedIds(next);
    },
    [availableIds, scopeKey]
  );

  return [
    useMemo(() => reconcileSidebarOrder(availableIds, orderedIds), [availableIds, orderedIds]),
    moveItem,
    replaceOrder,
  ];
}

function formatRelativeTime(value: string): string {
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return '';
  const minutes = Math.max(0, Math.floor((Date.now() - timestamp) / 60_000));
  if (minutes < 1) return '刚刚';
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days} 天前`;
  return new Date(timestamp).toLocaleDateString('zh-CN');
}

function projectInitial(name: string): string {
  return [...name][0]?.toUpperCase() ?? 'P';
}

async function copyProjectName(name: string): Promise<void> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(name);
      return;
    }
  } catch {
    // Insecure HTTP test environments can expose the Clipboard API but reject writes.
  }

  const textarea = document.createElement('textarea');
  textarea.value = name;
  textarea.readOnly = true;
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  textarea.select();
  document.execCommand('copy');
  textarea.remove();
}

interface ProjectRailItemProps {
  sortableId: string;
  fileId: string;
  path: string;
  updatedAt: number;
  createdAt: number;
  dateMode: 'created' | 'updated';
  active: boolean;
  isRenderTarget: boolean;
  selectionMode: boolean;
  selected: boolean;
  thumbnailGenerationEnabled: boolean;
  onClick: () => void;
  onEnterSelectionMode: () => void;
  onRename: (newName: string) => void;
  onDelete: () => void;
  onSetRenderTarget: () => void;
}

function ProjectRailItem({
  sortableId,
  fileId,
  path,
  updatedAt,
  createdAt,
  dateMode,
  active,
  isRenderTarget,
  selectionMode,
  selected,
  thumbnailGenerationEnabled,
  onClick,
  onEnterSelectionMode,
  onRename,
  onDelete,
  onSetRenderTarget,
}: ProjectRailItemProps) {
  const {
    thumbnailSrc,
    isGenerating,
    isRendering,
    isStale,
    status: thumbnailStatus,
    setVisibilityNode,
    retry: retryThumbnail,
  } = useWebProjectThumbnail(path, {
    active,
    enabled: thumbnailGenerationEnabled,
  });
  const displayName = useProjectDisplayName(fileId, path);
  const displayedAt = dateMode === 'created' ? createdAt : updatedAt;
  const dateLabel = dateMode === 'created' ? '创建' : '更新';
  const [isRenaming, setIsRenaming] = useState(false);
  const [renameValue, setRenameValue] = useState(displayName);
  const renameInputRef = useRef<HTMLInputElement>(null);
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: sortableId,
    disabled: selectionMode,
  });
  const setProjectNodeRef = useCallback(
    (node: HTMLDivElement | null) => {
      setNodeRef(node);
      setVisibilityNode(node);
    },
    [setNodeRef, setVisibilityNode]
  );
  const thumbnailFailed = thumbnailStatus === 'timeout' || thumbnailStatus === 'error';

  const startRename = () => {
    setRenameValue(displayName);
    setIsRenaming(true);
  };

  const commitRename = () => {
    const trimmed = renameValue.trim();
    if (trimmed && trimmed !== displayName) {
      onRename(trimmed);
    }
    setIsRenaming(false);
  };

  const cancelRename = () => {
    setRenameValue(displayName);
    setIsRenaming(false);
  };

  useEffect(() => {
    if (!isRenaming) return;

    const handleOutsidePointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Node && renameInputRef.current?.contains(target)) return;
      setRenameValue(displayName);
      setIsRenaming(false);
    };

    document.addEventListener('pointerdown', handleOutsidePointerDown, true);
    return () => document.removeEventListener('pointerdown', handleOutsidePointerDown, true);
  }, [displayName, isRenaming]);

  return (
    <div
      ref={setProjectNodeRef}
      className="group/project relative flex w-full shrink-0 flex-col gap-1"
      style={{
        transform: CSS.Transform.toString(transform),
        transition,
        opacity: isDragging ? 0.55 : 1,
        zIndex: isDragging ? 20 : undefined,
      }}
      data-testid="sortable-project-item"
      data-project-id={sortableId}
      data-thumbnail-status={thumbnailStatus}
    >
      {selectionMode ? (
        <span
          className="pointer-events-none absolute left-1.5 top-1.5 z-20 flex h-6 w-6 items-center justify-center rounded-md border shadow-sm"
          style={{
            background: selected
              ? 'var(--accent-primary)'
              : 'color-mix(in srgb, var(--bg-elevated) 88%, transparent)',
            borderColor: selected ? 'var(--accent-primary)' : 'var(--border-primary)',
            color: selected ? 'var(--text-inverse)' : 'transparent',
          }}
          aria-hidden="true"
          data-testid="project-selection-indicator"
        >
          <TbCheck size={15} strokeWidth={2.6} />
        </span>
      ) : (
        <button
          type="button"
          className="absolute left-1.5 top-1.5 z-20 flex h-6 w-5 touch-none cursor-grab items-center justify-center rounded-md border opacity-0 shadow-sm transition-opacity group-hover/project:opacity-70 hover:opacity-100 focus:opacity-100 active:cursor-grabbing"
          style={{
            background: 'color-mix(in srgb, var(--bg-elevated) 88%, transparent)',
            borderColor: 'var(--border-primary)',
            color: 'var(--text-secondary)',
          }}
          title={`拖拽排序 ${displayName}`}
          aria-label={`拖拽排序 ${displayName}`}
          data-testid="project-drag-handle"
          {...attributes}
          {...listeners}
          onClick={(event) => event.stopPropagation()}
        >
          <TbGripVertical size={13} aria-hidden="true" />
        </button>
      )}

      <ContextMenu.Root>
        <ContextMenu.Trigger asChild>
          <button
            type="button"
            className="project-rail-row group flex w-full items-center gap-3 rounded-lg p-2 text-left"
            data-selected={selected || active}
            title={displayName}
            aria-label={
              selectionMode
                ? `${selected ? '取消选择' : '选择'}项目 ${displayName}`
                : `打开项目 ${displayName}`
            }
            aria-current={active ? 'page' : undefined}
            aria-pressed={selectionMode ? selected : undefined}
            onClick={onClick}
            data-testid="project-rail-item"
            data-render-target={isRenderTarget ? 'true' : 'false'}
          >
            <span className="relative flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-[var(--bg-tertiary)] text-[var(--text-tertiary)]">
              {thumbnailSrc ? (
                <img
                  src={thumbnailSrc}
                  alt=""
                  className="h-full w-full object-cover transition-opacity"
                  style={{ opacity: isStale ? 0.72 : 1 }}
                  draggable={false}
                  loading="lazy"
                  decoding="async"
                  data-testid="project-render-thumbnail"
                  data-stale={isStale ? 'true' : undefined}
                />
              ) : (
                <>
                  <TbBox size={30} aria-hidden="true" />
                  <span className="absolute bottom-2 right-2 flex h-5 min-w-5 items-center justify-center rounded bg-[var(--bg-elevated)] px-1 text-[10px] font-semibold">
                    {projectInitial(displayName)}
                  </span>
                </>
              )}
              {isRendering || isGenerating ? (
                <span
                  className="absolute right-2 top-2 flex h-6 w-6 items-center justify-center rounded-md border"
                  style={{
                    background:
                      'color-mix(in srgb, var(--bg-elevated) 88%, var(--accent-primary) 12%)',
                    borderColor:
                      'color-mix(in srgb, var(--accent-primary) 45%, var(--border-primary))',
                    color: 'var(--accent-primary)',
                  }}
                  role="status"
                  aria-label={isRendering ? '正在渲染项目预览' : '正在生成项目预览'}
                  data-testid="project-loading-indicator"
                >
                  <TbLoader2
                    size={14}
                    strokeWidth={2.2}
                    className="motion-safe:animate-spin motion-reduce:animate-none"
                    aria-hidden="true"
                  />
                </span>
              ) : thumbnailFailed ? (
                <span
                  className="absolute right-2 top-2 flex h-6 w-6 items-center justify-center rounded-md border"
                  style={{
                    background: 'color-mix(in srgb, var(--bg-elevated) 90%, transparent)',
                    borderColor: 'var(--border-primary)',
                    color: 'var(--text-tertiary)',
                  }}
                  role="status"
                  aria-label={
                    thumbnailStatus === 'timeout' ? '项目缩略图渲染超时' : '项目缩略图生成失败'
                  }
                  title="右键可重新生成缩略图"
                  data-testid="project-thumbnail-failure"
                >
                  <TbRefresh size={13} aria-hidden="true" />
                </span>
              ) : null}
            </span>
            <span className="min-w-0 flex-1">
              {!isRenaming ? (
                <span className="project-rail-row__name block truncate text-xs font-semibold leading-5">
                  {displayName}
                </span>
              ) : null}
              <span
                className="mt-1 block truncate text-[10px] text-[var(--text-tertiary)]"
                title={
                  displayedAt > 0
                    ? `${dateLabel}：${new Date(displayedAt).toLocaleString('zh-CN')}`
                    : undefined
                }
              >
                {displayedAt > 0
                  ? `${dateLabel} · ${formatRelativeTime(new Date(displayedAt).toISOString())}`
                  : '本地项目'}
              </span>
            </span>
          </button>
        </ContextMenu.Trigger>

        <ContextMenu.Portal>
          <ContextMenu.Content
            className="glass-overlay glass-overlay--dense z-[1000] min-w-[176px] rounded-md border p-1 shadow-lg"
            style={{
              borderColor: 'var(--border-primary)',
            }}
          >
            {!isRenderTarget ? (
              <ContextMenu.Item
                className="flex cursor-pointer items-center gap-2 rounded px-2.5 py-2 text-xs text-[var(--text-secondary)] outline-none data-[highlighted]:bg-[var(--bg-tertiary)] data-[highlighted]:text-[var(--text-primary)]"
                onSelect={onSetRenderTarget}
              >
                <TbPlayerPlayFilled size={13} aria-hidden="true" />
                设为渲染目标
              </ContextMenu.Item>
            ) : null}
            {thumbnailFailed ? (
              <ContextMenu.Item
                className="flex cursor-pointer items-center gap-2 rounded px-2.5 py-2 text-xs text-[var(--text-secondary)] outline-none data-[highlighted]:bg-[var(--bg-tertiary)] data-[highlighted]:text-[var(--text-primary)]"
                onSelect={retryThumbnail}
              >
                <TbRefresh size={13} aria-hidden="true" />
                重新生成缩略图
              </ContextMenu.Item>
            ) : null}
            <ContextMenu.Item
              className="flex cursor-pointer items-center gap-2 rounded px-2.5 py-2 text-xs text-[var(--text-secondary)] outline-none data-[highlighted]:bg-[var(--bg-tertiary)] data-[highlighted]:text-[var(--text-primary)]"
              onSelect={startRename}
            >
              <TbPencil size={13} aria-hidden="true" />
              重命名
            </ContextMenu.Item>
            <ContextMenu.Item
              className="flex cursor-pointer items-center gap-2 rounded px-2.5 py-2 text-xs text-[var(--text-secondary)] outline-none data-[highlighted]:bg-[var(--bg-tertiary)] data-[highlighted]:text-[var(--text-primary)]"
              onSelect={() => void copyProjectName(displayName)}
            >
              <TbCopy size={13} aria-hidden="true" />
              复制项目名
            </ContextMenu.Item>
            <ContextMenu.Item
              className="flex cursor-pointer items-center gap-2 rounded px-2.5 py-2 text-xs text-[var(--text-secondary)] outline-none data-[highlighted]:bg-[var(--bg-tertiary)] data-[highlighted]:text-[var(--text-primary)]"
              onSelect={() => revealProject(path)}
            >
              <TbFolderOpen size={13} aria-hidden="true" />
              {revealLabel()}
            </ContextMenu.Item>
            <ContextMenu.Item
              className="flex cursor-pointer items-center gap-2 rounded px-2.5 py-2 text-xs text-[var(--text-secondary)] outline-none data-[highlighted]:bg-[var(--bg-tertiary)] data-[highlighted]:text-[var(--text-primary)]"
              onSelect={onEnterSelectionMode}
            >
              <TbCheckbox size={13} aria-hidden="true" />
              多选
            </ContextMenu.Item>
            <ContextMenu.Separator className="my-1 h-px bg-[var(--border-subtle)]" />
            <ContextMenu.Item
              className="flex cursor-pointer items-center gap-2 rounded px-2.5 py-2 text-xs text-[var(--status-error)] outline-none data-[highlighted]:bg-[var(--bg-tertiary)]"
              onSelect={onDelete}
            >
              <TbTrash size={13} aria-hidden="true" />
              {isExternalProject(path) ? '从列表移除' : '删除'}
            </ContextMenu.Item>
          </ContextMenu.Content>
        </ContextMenu.Portal>
      </ContextMenu.Root>

      {isRenaming ? (
        <input
          ref={renameInputRef}
          autoFocus
          value={renameValue}
          aria-label={`重命名项目 ${displayName}`}
          className="h-7 w-full rounded-md border px-1.5 text-center text-xs font-semibold outline-none"
          style={{
            background: 'var(--bg-primary)',
            borderColor: 'var(--accent-primary)',
            color: 'var(--text-primary)',
          }}
          onFocus={(event) => event.currentTarget.select()}
          onChange={(event) => setRenameValue(event.target.value)}
          onBlur={cancelRename}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              commitRename();
            } else if (event.key === 'Escape') {
              event.preventDefault();
              cancelRename();
            }
          }}
          onClick={(event) => event.stopPropagation()}
          data-testid="project-rename-input"
        />
      ) : null}
    </div>
  );
}

interface SortableConversationItemProps {
  conversation: AiConversationListItem;
  active: boolean;
  selectionMode: boolean;
  selected: boolean;
  onLoad: () => void;
  onDelete: () => void;
  onEnterSelectionMode: () => void;
  onToggleSelection: () => void;
}

function SortableConversationItem({
  conversation,
  active,
  selectionMode,
  selected,
  onLoad,
  onDelete,
  onEnterSelectionMode,
  onToggleSelection,
}: SortableConversationItemProps) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: conversation.conversationId,
    disabled: selectionMode,
  });
  const highlighted = selected || active;

  return (
    <div
      ref={setNodeRef}
      className="group mb-1 flex items-center rounded-lg border"
      style={{
        transform: CSS.Transform.toString(transform),
        transition,
        opacity: isDragging ? 0.55 : 1,
        zIndex: isDragging ? 20 : undefined,
        borderColor: highlighted
          ? 'color-mix(in srgb, var(--accent-primary) 50%, transparent)'
          : 'transparent',
        background: highlighted ? 'var(--bg-tertiary)' : 'transparent',
      }}
      data-testid="sortable-conversation-item"
      data-conversation-id={conversation.conversationId}
    >
      {selectionMode ? (
        <span
          className="ml-1 flex h-7 w-5 shrink-0 items-center justify-center"
          aria-hidden="true"
          data-testid="conversation-selection-indicator"
        >
          <span
            className="flex h-4 w-4 items-center justify-center rounded border"
            style={{
              background: selected ? 'var(--accent-primary)' : 'var(--bg-elevated)',
              borderColor: selected ? 'var(--accent-primary)' : 'var(--border-primary)',
              color: selected ? 'var(--text-inverse)' : 'transparent',
            }}
          >
            <TbCheck size={11} strokeWidth={2.6} />
          </span>
        </span>
      ) : (
        <button
          type="button"
          className="ml-1 flex h-7 w-5 shrink-0 touch-none cursor-grab items-center justify-center rounded text-[var(--text-tertiary)] opacity-50 transition-opacity hover:bg-[var(--bg-elevated)] hover:opacity-100 focus:opacity-100 active:cursor-grabbing"
          title={`拖拽排序 ${conversation.title}`}
          aria-label={`拖拽排序 ${conversation.title}`}
          data-testid="conversation-drag-handle"
          {...attributes}
          {...listeners}
        >
          <TbGripVertical size={13} aria-hidden="true" />
        </button>
      )}
      <ContextMenu.Root>
        <ContextMenu.Trigger asChild>
          <button
            type="button"
            className="min-w-0 flex-1 px-2 py-2 text-left"
            title={conversation.title}
            aria-label={
              selectionMode
                ? `${selected ? '取消选择' : '选择'}对话 ${conversation.title}`
                : `打开对话 ${conversation.title}`
            }
            aria-current={active ? 'page' : undefined}
            aria-pressed={selectionMode ? selected : undefined}
            onClick={selectionMode ? onToggleSelection : onLoad}
            data-testid="conversation-item"
          >
            <div className="truncate text-xs font-medium text-[var(--text-primary)]">
              {conversation.title}
            </div>
            <div className="mt-1 flex items-center gap-1.5 text-[10px] text-[var(--text-tertiary)]">
              <span>{conversation.messageCount} 条消息</span>
              <span>·</span>
              <span>
                {formatConversationTimestamp(
                  conversation.lastMessageTime ?? conversation.updateTime,
                  'zh-CN'
                )}
              </span>
            </div>
          </button>
        </ContextMenu.Trigger>
        <ContextMenu.Portal>
          <ContextMenu.Content
            className="glass-overlay glass-overlay--dense z-[1000] min-w-[160px] rounded-md border p-1 shadow-lg"
            style={{
              borderColor: 'var(--border-primary)',
            }}
          >
            <ContextMenu.Item
              className="flex cursor-pointer items-center gap-2 rounded px-2.5 py-2 text-xs text-[var(--text-secondary)] outline-none data-[highlighted]:bg-[var(--bg-tertiary)] data-[highlighted]:text-[var(--text-primary)]"
              onSelect={onEnterSelectionMode}
            >
              <TbCheckbox size={13} aria-hidden="true" />
              多选
            </ContextMenu.Item>
            <ContextMenu.Separator className="my-1 h-px bg-[var(--border-subtle)]" />
            <ContextMenu.Item
              className="flex cursor-pointer items-center gap-2 rounded px-2.5 py-2 text-xs text-[var(--status-error)] outline-none data-[highlighted]:bg-[var(--bg-tertiary)]"
              onSelect={onDelete}
            >
              <TbTrash size={13} aria-hidden="true" />
              删除
            </ContextMenu.Item>
          </ContextMenu.Content>
        </ContextMenu.Portal>
      </ContextMenu.Root>
      {selectionMode ? null : (
        <IconButton
          size="sm"
          title="删除对话"
          className="mr-1 opacity-0 group-hover:opacity-100"
          onClick={onDelete}
        >
          <TbTrash size={12} />
        </IconButton>
      )}
    </div>
  );
}

export function WorkspaceSidebar({
  activeFilePath: viewedPath,
  onCreateProject,
  onProjectClick,
  onNewConversation,
  onLoadConversation,
  onDeleteProject,
  onPreviewProjectVersion,
  onSetRenderTarget,
  collapsed,
}: WorkspaceSidebarProps) {
  const navigationHost = useWorkspaceComposerNavigationHost();
  const headingHost = useWorkspaceProjectHeadingHost();
  const [tab, setTab] = useState<ProjectContextTab | null>(null);
  const [conversations, setConversations] = useState<AiConversationListItem[]>([]);
  const [conversationsLoading, setConversationsLoading] = useState(true);
  // Only a slow first load shows the loading state; fast ones go straight to the result.
  const [showConversationsLoading, setShowConversationsLoading] = useState(false);
  useEffect(() => {
    if (!conversationsLoading) {
      setShowConversationsLoading(false);
      return;
    }
    const timer = window.setTimeout(
      () => setShowConversationsLoading(true),
      CONVERSATIONS_LOADING_DELAY_MS
    );
    return () => window.clearTimeout(timer);
  }, [conversationsLoading]);
  const [versions, setVersions] = useState<ProjectFileModelVersion[]>([]);
  const [versionsLoading, setVersionsLoading] = useState(false);
  const [restoringVersion, setRestoringVersion] = useState<number | null>(null);
  const [selectedProjectVersion, setSelectedProjectVersion] = useState<number | null>(null);
  const [previewingProjectVersion, setPreviewingProjectVersion] = useState<number | null>(null);
  const [projectSelectionMode, setProjectSelectionMode] = useState(false);
  const [selectedProjectIds, setSelectedProjectIds] = useState<Set<string>>(() => new Set());
  const [deletingProjectIds, setDeletingProjectIds] = useState<Set<string>>(() => new Set());
  const deletingProjectIdsRef = useRef(new Set<string>());
  const [deletingSelectedProjects, setDeletingSelectedProjects] = useState(false);
  const [conversationSelectionMode, setConversationSelectionMode] = useState(false);
  const [selectedConversationIds, setSelectedConversationIds] = useState<Set<string>>(
    () => new Set()
  );
  const [deletingSelectedConversations, setDeletingSelectedConversations] = useState(false);
  const [cloudStorageUsage, setCloudStorageUsage] = useState<CloudProjectStorageUsage | null>(null);
  const [projectSortMode, setProjectSortMode] = useState<ProjectSortMode>(() =>
    getDefaultProjectSortMode()
  );
  const [projectSortDirection, setProjectSortDirection] = useState<ProjectSortDirection>('desc');
  const [projectSortMetadata, setProjectSortMetadata] = useState<
    Record<string, ProjectSortMetadata>
  >({});
  const [projectNameRevision, setProjectNameRevision] = useState(0);
  const projectMetadataRevision = useProjectMetadataRevision();
  useEffect(() => {
    const refreshDeletedProjects = (event: StorageEvent) => {
      if (event.key?.startsWith('innocad-deleted-project-v1:'))
        setProjectNameRevision((value) => value + 1);
    };
    window.addEventListener('storage', refreshDeletedProjects);
    return () => window.removeEventListener('storage', refreshDeletedProjects);
  }, []);
  const projectRailListRef = useRef<HTMLDivElement>(null);
  const revealedProjectRef = useRef<string | null>(null);
  const cloudStorageRequestId = useRef(0);
  const conversationsRequestId = useRef(0);
  // Project whose conversation list has loaded at least once. Background refreshes for
  // it (saves, cloud pulls) update the list silently instead of flashing a spinner.
  const conversationsLoadedFileIdRef = useRef<string | null>(null);
  const versionsRequestId = useRef(0);
  const { theme } = useTheme();
  const [settings] = useSettings();
  const versionPreviewSceneStyle = useMemo(() => getPreviewSceneStyle(theme), [theme]);
  const files = useProjectStore((project) => project.files);
  // 列表里只有项目：看着零件文件时，选中的还是它的项目。
  const activeFilePath = mainOf(viewedPath, files);
  const renderTargetPath = useProjectStore((project) => mainOf(project.renderTargetPath, project.files));
  const authSession = useAuthSession();
  const activeFile = activeFilePath ? files[activeFilePath] : null;
  const activeFileId = activeFile?.id ?? null;
  const cloudBinding = useProjectCloudBinding(activeFileId);
  const bindingsRevision = useProjectCloudBindingsRevision();
  const [remoteCatalogReady, setRemoteCatalogReady] = useState(false);
  const cleanupActivePath = useRef(activeFilePath);
  cleanupActivePath.current = activeFilePath;
  const [remoteProjects, setRemoteProjects] = useState<CloudProjectListItem[]>([]);
  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    let pending = false;
    let refreshAgain = false;
    setRemoteProjects([]);
    setRemoteCatalogReady(!authSession?.user.userId);
    const refresh = async () => {
      if (!authSession?.user.userId || cancelled) return;
      if (pending) {
        refreshAgain = true;
        return;
      }
      pending = true;
      try {
        const projects = await listMyProjects();
        if (!cancelled) {
          setRemoteProjects(projects);
          setRemoteCatalogReady(true);
        }
      } catch {
        /* Keep known timestamps on transient failure. */
      } finally {
        pending = false;
        if (refreshAgain && !cancelled) {
          refreshAgain = false;
          schedule();
        }
      }
    };
    const schedule = () => {
      clearTimeout(timer);
      timer = setTimeout(() => void refresh(), 500);
    };
    void refresh();
    window.addEventListener(CLOUD_PROJECT_STORAGE_CHANGED_EVENT, schedule);
    window.addEventListener('focus', schedule);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      window.removeEventListener(CLOUD_PROJECT_STORAGE_CHANGED_EVENT, schedule);
      window.removeEventListener('focus', schedule);
    };
  }, [authSession?.user.userId]);
  const remoteUpdatedByKey = useMemo(
    () =>
      new Map(
        remoteProjects.map((project) => [project.clientSyncKey, Date.parse(project.updatedAt)])
      ),
    [remoteProjects]
  );
  const remoteCreatedByKey = useMemo(
    () =>
      new Map(
        remoteProjects.map((project) => [
          project.clientSyncKey,
          Date.parse(project.createdAt ?? '') || 0,
        ])
      ),
    [remoteProjects]
  );
  const activeFileIdRef = useRef(activeFileId);
  const activeProjectIdRef = useRef(cloudBinding?.projectId ?? null);
  activeFileIdRef.current = activeFileId;
  activeProjectIdRef.current = cloudBinding?.projectId ?? null;
  const activeProjectName = useProjectDisplayName(activeFileId, activeFilePath);
  const projectEntries = useMemo(
    () =>
      listProjectPaths(files)
        .filter((path) => !isProjectDeleted(files[path].id))
        .map((path) => {
          const binding = getProjectCloudBinding(files[path].id);
          const activity = projectContentActivity(path, files);
          const name = getProjectDisplayName(files[path].id, path);
          return {
            id: files[path]?.id ?? path,
            path,
            name,
            ...activity,
            hasLocalChanges: binding
              ? binding.localContentHash !== activity.syncContentHash ||
                binding.projectName !== name
              : true,
            remoteUpdatedAt: Math.max(
              remoteUpdatedByKey.get(getProjectClientSyncKey(files[path].id)) || 0,
              Date.parse(getProjectCloudBinding(files[path].id)?.updatedAt ?? '') || 0
            ),
            remoteCreatedAt:
              remoteCreatedByKey.get(getProjectClientSyncKey(files[path].id)) ||
              Date.parse(binding?.createdAt ?? '') ||
              0,
          };
        }),
    [
      files,
      projectMetadataRevision,
      projectNameRevision,
      remoteUpdatedByKey,
      remoteCreatedByKey,
      bindingsRevision,
    ]
  );
  useEffect(() => {
    if (!remoteCatalogReady) return;
    const timer = setTimeout(() => {
      void cleanupEmptyProjects(remoteProjects, () => cleanupActivePath.current).then((count) => {
        if (count > 0) toast.success(`已清理 ${count} 个重复空白项目`);
      });
    }, 800);
    return () => clearTimeout(timer);
  }, [files, remoteProjects, remoteCatalogReady, authSession?.user.userId]);
  const projectIds = useMemo(() => projectEntries.map((project) => project.id), [projectEntries]);
  const projectOrderScope = `projects:${authSession?.user.userId ?? 'anonymous'}`;
  const [orderedProjectIds, , replaceProjectOrder] = usePersistentSidebarOrder(
    projectOrderScope,
    projectIds
  );
  const visibleProjects = useMemo(() => {
    const metadataById = projectSortMetadata;
    const customRankById = new Map(orderedProjectIds.map((id, index) => [id, index]));
    const sortableEntries = projectEntries.map((project, index) => {
      const metadata = metadataById[project.id];
      return {
        ...project,
        createdAt:
          metadata?.createdAt ?? resolveProjectCreatedAt(project.remoteCreatedAt, undefined),
        updatedAt: metadata?.updatedAt ?? project.remoteUpdatedAt,
        fallbackIndex: customRankById.get(project.id) ?? index,
        insertionIndex: index,
      };
    });
    const sorted = sortProjectEntries(sortableEntries, projectSortMode, projectSortDirection);
    return sorted;
  }, [
    orderedProjectIds,
    projectEntries,
    projectSortMetadata,
    projectSortMode,
    projectSortDirection,
  ]);
  const railProjects = visibleProjects;
  const visibleProjectIds = useMemo(
    () => railProjects.map((project) => project.id),
    [railProjects]
  );
  const selectedProjects = useMemo(
    () => visibleProjects.filter((project) => selectedProjectIds.has(project.id)),
    [selectedProjectIds, visibleProjects]
  );

  useEffect(() => {
    const mode = readProjectSortMode(projectOrderScope);
    setProjectSortMode(mode);
    setProjectSortDirection(readProjectSortDirection(projectOrderScope, mode));
  }, [projectOrderScope]);

  useEffect(() => {
    setProjectSortMetadata(reconcileProjectSortMetadata(projectOrderScope, projectEntries));
  }, [projectEntries, projectOrderScope]);

  useLayoutEffect(() => {
    if (collapsed || !activeFileId) {
      revealedProjectRef.current = null;
      return;
    }

    const revealKey = `${projectOrderScope}:${activeFileId}`;
    // Reveal only on activation or reopening. Background catalog/binding updates
    // recreate visibleProjectIds even when the order is unchanged; they must not
    // pull the user away from the projects they are browsing.
    if (revealedProjectRef.current === revealKey) return;
    // A new row gets its sort timestamps in a passive effect. Wait for those
    // before revealing it so creation-time sorting has placed it correctly.
    if (!projectSortMetadata[activeFileId]) return;

    const activeProject =
      projectRailListRef.current?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!activeProject) return;
    activeProject.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    revealedProjectRef.current = revealKey;
  }, [activeFileId, collapsed, projectOrderScope, projectSortMetadata, visibleProjectIds]);

  const conversationScopeKey = useMemo(
    () =>
      getProjectConversationScopeKey(
        authSession?.user.userId ?? null,
        cloudBinding?.projectId ?? null,
        activeFileId
      ),
    [activeFileId, authSession?.user.userId, cloudBinding?.projectId]
  );
  const legacyConversationId = getWebFileConversationId(activeFileId);
  const activeConversationId = useActiveProjectConversationId(
    conversationScopeKey,
    legacyConversationId
  );
  const conversationIds = useMemo(
    () => conversations.map((conversation) => conversation.conversationId),
    [conversations]
  );
  const [orderedConversationIds, moveConversation] = usePersistentSidebarOrder(
    `conversations:${conversationScopeKey ?? 'none'}`,
    conversationIds,
    true
  );
  const orderedConversations = useMemo(() => {
    const byId = new Map(
      conversations.map((conversation) => [conversation.conversationId, conversation])
    );
    return orderedConversationIds.flatMap((id) => {
      const conversation = byId.get(id);
      return conversation ? [conversation] : [];
    });
  }, [conversations, orderedConversationIds]);
  const selectedConversations = useMemo(
    () =>
      orderedConversations.filter((conversation) =>
        selectedConversationIds.has(conversation.conversationId)
      ),
    [orderedConversations, selectedConversationIds]
  );
  const sortingSensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: {
        distance: 6,
      },
    }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    })
  );

  const refreshCloudStorageUsage = useCallback(async () => {
    const requestId = ++cloudStorageRequestId.current;
    if (!authSession) {
      setCloudStorageUsage(null);
      return;
    }
    try {
      const usage = await getMyProjectStorageUsage();
      if (requestId === cloudStorageRequestId.current) {
        setCloudStorageUsage(usage);
      }
    } catch {
      if (requestId === cloudStorageRequestId.current) {
        setCloudStorageUsage(null);
      }
    }
  }, [authSession]);

  useEffect(() => {
    void refreshCloudStorageUsage();
    const handleStorageChanged = () => void refreshCloudStorageUsage();
    window.addEventListener(CLOUD_PROJECT_STORAGE_CHANGED_EVENT, handleStorageChanged);
    return () =>
      window.removeEventListener(CLOUD_PROJECT_STORAGE_CHANGED_EVENT, handleStorageChanged);
  }, [refreshCloudStorageUsage]);

  const enterProjectSelectionMode = useCallback((projectId: string) => {
    setProjectSelectionMode(true);
    setSelectedProjectIds((current) => {
      if (current.has(projectId)) return current;
      const next = new Set(current);
      next.add(projectId);
      return next;
    });
  }, []);

  const exitProjectSelectionMode = useCallback(() => {
    if (deletingSelectedProjects) return;
    setProjectSelectionMode(false);
    setSelectedProjectIds(new Set());
  }, [deletingSelectedProjects]);

  const toggleProjectSelection = useCallback((projectId: string) => {
    setSelectedProjectIds((current) => {
      const next = new Set(current);
      if (next.has(projectId)) {
        next.delete(projectId);
      } else {
        next.add(projectId);
      }
      return next;
    });
  }, []);

  useEffect(() => {
    const availableIds = new Set(projectIds);
    setSelectedProjectIds((current) => {
      const next = new Set([...current].filter((id) => availableIds.has(id)));
      if (next.size === current.size && [...next].every((id) => current.has(id))) return current;
      return next;
    });
  }, [projectIds]);

  const enterConversationSelectionMode = useCallback((conversationId: string) => {
    setConversationSelectionMode(true);
    setSelectedConversationIds((current) => {
      if (current.has(conversationId)) return current;
      const next = new Set(current);
      next.add(conversationId);
      return next;
    });
  }, []);

  const exitConversationSelectionMode = useCallback(() => {
    if (deletingSelectedConversations) return;
    setConversationSelectionMode(false);
    setSelectedConversationIds(new Set());
  }, [deletingSelectedConversations]);

  const toggleConversationSelection = useCallback((conversationId: string) => {
    setSelectedConversationIds((current) => {
      const next = new Set(current);
      if (next.has(conversationId)) {
        next.delete(conversationId);
      } else {
        next.add(conversationId);
      }
      return next;
    });
  }, []);

  useEffect(() => {
    const availableIds = new Set(conversationIds);
    setSelectedConversationIds((current) => {
      const next = new Set([...current].filter((id) => availableIds.has(id)));
      if (next.size === current.size && [...next].every((id) => current.has(id))) return current;
      return next;
    });
  }, [conversationIds]);

  const refreshConversations = useCallback(async () => {
    const requestId = ++conversationsRequestId.current;
    if (!activeFileId) {
      conversationsLoadedFileIdRef.current = null;
      setConversations([]);
      setConversationsLoading(false);
      return;
    }
    if (conversationsLoadedFileIdRef.current !== activeFileId) {
      // A different project: drop the previous project's rows. A project just made with
      // "New project" has no conversations yet (it stays local and unbound until AI models
      // it), so it shows its empty state at once; others show loading until the first load.
      setConversations([]);
      setConversationsLoading(
        !(isProjectCloudSyncDeferred(activeFileId) && !cloudBinding?.projectId)
      );
    }
    try {
      const items = await listAiConversations(
        1,
        100,
        cloudBinding?.projectId && activeFileId
          ? {
              projectId: cloudBinding.projectId,
              projectFileId: activeFileId,
            }
          : undefined
      );
      const prefix = getProjectConversationIdPrefix(activeFileId);
      if (requestId === conversationsRequestId.current) {
        setConversations(
          items.filter(
            (item) =>
              item.projectId === cloudBinding?.projectId ||
              (prefix !== null && item.conversationId.startsWith(prefix)) ||
              item.conversationId === legacyConversationId ||
              item.conversationId === activeConversationId
          )
        );
      }
    } catch {
      // A failed background refresh keeps the rows already shown for this project.
      if (
        requestId === conversationsRequestId.current &&
        conversationsLoadedFileIdRef.current !== activeFileId
      ) {
        setConversations([]);
      }
    } finally {
      if (requestId === conversationsRequestId.current) {
        conversationsLoadedFileIdRef.current = activeFileId;
        setConversationsLoading(false);
      }
    }
  }, [activeConversationId, activeFileId, cloudBinding?.projectId, legacyConversationId]);

  const handleRenameProject = useCallback(
    async (fileId: string, name: string) => {
      const normalizedName = setProjectDisplayName(fileId, name);
      setProjectNameRevision((current) => current + 1);
      setProjectSortMetadata(markProjectSortMetadataUpdated(projectOrderScope, fileId));
      const binding = getProjectCloudBinding(fileId);
      if (!binding || binding.projectName === normalizedName) return;
      try {
        await updateProjectMetadata(binding.projectId, { projectName: normalizedName });
        updateProjectCloudBinding(fileId, {
          projectName: normalizedName,
          syncedAt: Date.now(),
        });
      } catch (error) {
        console.warn('Failed to synchronize project name', error);
        toast.error('项目名已保存在本地，云端同步将在稍后重试');
      }
    },
    [projectOrderScope]
  );

  const refreshVersions = useCallback(async () => {
    const requestId = ++versionsRequestId.current;
    if (!cloudBinding?.projectId || !activeFileId || !activeFilePath) {
      setVersions([]);
      setSelectedProjectVersion(null);
      return;
    }
    setVersionsLoading(true);
    try {
      const summaries = await listProjectVersions(
        cloudBinding.projectId,
        1,
        PROJECT_VERSION_PAGE_SIZE
      );
      const details = await Promise.all(
        summaries.map((summary) => getProjectVersion(cloudBinding.projectId, summary.version))
      );
      if (requestId !== versionsRequestId.current) return;
      const nextVersions = buildProjectFileModelVersions(
        cloudBinding.projectId,
        activeFileId,
        activeFilePath,
        details
      );
      setVersions(nextVersions);
      setSelectedProjectVersion((selected) =>
        selected !== null && nextVersions.some((version) => version.projectVersion === selected)
          ? selected
          : (nextVersions[0]?.projectVersion ?? null)
      );
    } catch {
      if (requestId === versionsRequestId.current) {
        setVersions([]);
        setSelectedProjectVersion(null);
      }
    } finally {
      if (requestId === versionsRequestId.current) {
        setVersionsLoading(false);
      }
    }
  }, [activeFileId, activeFilePath, cloudBinding?.projectId]);

  useEffect(() => {
    void refreshConversations();
    const handleChanged = () => void refreshConversations();
    window.addEventListener(AI_CONVERSATIONS_CHANGED_EVENT, handleChanged);
    window.addEventListener(AI_CONVERSATIONS_CLOUD_PULL_EVENT, handleChanged);
    return () => {
      window.removeEventListener(AI_CONVERSATIONS_CHANGED_EVENT, handleChanged);
      window.removeEventListener(AI_CONVERSATIONS_CLOUD_PULL_EVENT, handleChanged);
    };
  }, [refreshConversations]);

  useEffect(() => {
    if (tab === 'versions') {
      void refreshVersions();
      return;
    }
    versionsRequestId.current += 1;
    setVersionsLoading(false);
  }, [cloudBinding?.version, refreshVersions, tab]);

  useEffect(() => {
    setTab(null);
    setConversations([]);
    setVersions([]);
    setSelectedProjectVersion(null);
    setPreviewingProjectVersion(null);
    setConversationSelectionMode(false);
    setSelectedConversationIds(new Set());
  }, [activeFileId]);

  // Dragging in any sort mode turns what the user sees into their own custom order.
  const handleProjectDragEnd = useCallback(
    ({ active, over }: DragEndEvent) => {
      if (!over || active.id === over.id) return;
      replaceProjectOrder(moveSidebarOrder(visibleProjectIds, String(active.id), String(over.id)));
      if (projectSortMode === 'custom') return;
      const direction = getDefaultProjectSortDirection('custom');
      setProjectSortMode('custom');
      setProjectSortDirection(direction);
      writeProjectSortMode(projectOrderScope, 'custom');
      writeProjectSortDirection(projectOrderScope, 'custom', direction);
    },
    [projectOrderScope, projectSortMode, replaceProjectOrder, visibleProjectIds]
  );

  const handleConversationDragEnd = useCallback(
    ({ active, over }: DragEndEvent) => {
      if (!over || active.id === over.id) return;
      moveConversation(String(active.id), String(over.id));
    },
    [moveConversation]
  );

  const handleDeleteConversation = useCallback(
    async (conversationId: string) => {
      const copy = getDeleteConversationDialogCopy();
      const confirmed = await confirmDialog(copy.message, {
        title: copy.title,
        kind: 'warning',
        okLabel: copy.okLabel,
        cancelLabel: copy.cancelLabel,
      });
      if (!confirmed) return;
      try {
        await deleteAiConversation(conversationId);
        await refreshConversations();
        if (conversationId === activeConversationId) onNewConversation();
      } catch (error) {
        console.error('Failed to delete conversation', error);
        toast.error('云端对话删除失败，本地内容已保留，请重试');
      }
    },
    [activeConversationId, onNewConversation, refreshConversations]
  );

  const handleDeleteSelectedConversations = useCallback(async () => {
    if (selectedConversations.length === 0 || deletingSelectedConversations) return;

    const copy = getDeleteConversationsDialogCopy(selectedConversations.length);
    const confirmed = await confirmDialog(copy.message, {
      title: copy.title,
      kind: 'warning',
      okLabel: copy.okLabel,
      cancelLabel: copy.cancelLabel,
    });
    if (!confirmed) return;

    setDeletingSelectedConversations(true);
    let deletedCount = 0;
    let deletedActive = false;
    try {
      for (const conversation of selectedConversations) {
        await deleteAiConversation(conversation.conversationId);
        deletedCount += 1;
        if (conversation.conversationId === activeConversationId) {
          deletedActive = true;
        }
        setSelectedConversationIds((current) => {
          const next = new Set(current);
          next.delete(conversation.conversationId);
          return next;
        });
      }
      setConversationSelectionMode(false);
      if (deletedActive) onNewConversation();
      await refreshConversations();
    } catch (error) {
      console.error('Failed to delete selected conversations', error);
      toast.error(
        deletedCount > 0 ? '部分对话删除失败，请选择剩余对话后重试' : '删除对话失败，请重试'
      );
      await refreshConversations();
    } finally {
      setDeletingSelectedConversations(false);
    }
  }, [
    activeConversationId,
    deletingSelectedConversations,
    onNewConversation,
    refreshConversations,
    selectedConversations,
  ]);

  const deleteProject = useCallback(
    async (fileId: string, filePath: string) => {
      if (deletingProjectIdsRef.current.has(fileId)) return;
      deletingProjectIdsRef.current.add(fileId);
      setDeletingProjectIds(new Set(deletingProjectIdsRef.current));
      try {
        await deleteCloudProjectData({
          fileId,
          userId: authSession?.user.userId ?? null,
        });
        await onDeleteProject(filePath);
        deleteLocalProjectData({
          fileId,
          filePath,
          userId: authSession?.user.userId ?? null,
        });
      } finally {
        deletingProjectIdsRef.current.delete(fileId);
        setDeletingProjectIds(new Set(deletingProjectIdsRef.current));
      }
    },
    [authSession?.user.userId, onDeleteProject]
  );

  const handleDeleteProject = useCallback(
    async (fileId: string, filePath: string) => {
      const copy = getDeleteProjectDialogCopy(getProjectDisplayName(fileId, filePath));
      const confirmed = await confirmDialog(copy.message, {
        title: copy.title,
        kind: 'warning',
        okLabel: copy.okLabel,
        cancelLabel: copy.cancelLabel,
      });
      if (!confirmed) return;

      try {
        await deleteProject(fileId, filePath);
      } catch (error) {
        console.error('Failed to delete project', error);
        toast.error('云端项目删除失败，本地项目已保留，请重试');
      }
    },
    [deleteProject]
  );

  /**
   * Confirm once, then delete in order. Resolves true only when every project was deleted;
   * `onDeleted` lets each caller drop a project from its own selection as it goes.
   */
  const confirmAndDeleteProjects = useCallback(
    async (
      projects: readonly { id: string; path: string }[],
      onDeleted?: (id: string) => void
    ): Promise<boolean> => {
      if (projects.length === 0) return false;
      const copy = getDeleteProjectsDialogCopy(
        projects.map((project) => getProjectDisplayName(project.id, project.path))
      );
      const confirmed = await confirmDialog(copy.message, {
        title: copy.title,
        kind: 'warning',
        okLabel: copy.okLabel,
        cancelLabel: copy.cancelLabel,
      });
      if (!confirmed) return false;

      let deletedCount = 0;
      try {
        for (const project of projects) {
          await deleteProject(project.id, project.path);
          deletedCount += 1;
          onDeleted?.(project.id);
        }
        return true;
      } catch (error) {
        console.error('Failed to delete selected projects', error);
        toast.error(
          deletedCount > 0 ? '部分项目删除失败，请选择剩余项目后重试' : '删除项目失败，请重试'
        );
        return false;
      }
    },
    [deleteProject]
  );

  const handleDeleteSelectedProjects = useCallback(async () => {
    if (selectedProjects.length === 0 || deletingSelectedProjects) return;
    setDeletingSelectedProjects(true);
    try {
      const deletedAll = await confirmAndDeleteProjects(selectedProjects, (id) =>
        setSelectedProjectIds((current) => {
          const next = new Set(current);
          next.delete(id);
          return next;
        })
      );
      if (deletedAll) setProjectSelectionMode(false);
    } finally {
      setDeletingSelectedProjects(false);
    }
  }, [confirmAndDeleteProjects, deletingSelectedProjects, selectedProjects]);

  const handleRestoreVersion = useCallback(
    async (version: ProjectFileModelVersion) => {
      if (
        !cloudBinding?.projectId ||
        version.projectId !== cloudBinding.projectId ||
        !activeFileId ||
        !activeFilePath ||
        restoringVersion !== null
      ) {
        return;
      }
      const confirmed = await confirmDialog(
        `将项目“${activeProjectName}”的 v${version.modelVersion} 恢复为新版本？`,
        {
          title: '恢复模型版本',
          kind: 'warning',
          okLabel: '恢复',
          cancelLabel: '取消',
        }
      );
      if (
        !confirmed ||
        activeFileIdRef.current !== activeFileId ||
        activeProjectIdRef.current !== version.projectId
      ) {
        return;
      }

      setRestoringVersion(version.modelVersion);
      try {
        const current = await getProjectContent(cloudBinding.projectId);
        const targetPath =
          Object.entries(current.fileIds ?? {}).find(([, id]) => id === activeFileId)?.[0] ??
          activeFilePath;
        const nextFiles = {
          ...(current.files ?? { [targetPath]: current.sourceCode }),
          [targetPath]: version.sourceCode,
        };
        const updated = await updateProjectContent(cloudBinding.projectId, {
          baseVersion: current.version,
          renderTarget: current.renderTarget,
          files: nextFiles,
          fileIds: current.fileIds,
        });
        const project = getProjectStore().getState();
        project.updateFileContent(activeFilePath, version.sourceCode);
        project.markFileSaved(activeFilePath, version.sourceCode);
        updateProjectCloudBinding(activeFileId, {
          version: updated.version,
          contentHash: updated.contentHash,
          syncedAt: Date.now(),
        });
        await refreshVersions();
      } finally {
        setRestoringVersion(null);
      }
    },
    [
      activeFileId,
      activeFilePath,
      activeProjectName,
      cloudBinding?.projectId,
      refreshVersions,
      restoringVersion,
    ]
  );

  const handlePreviewVersion = useCallback(
    async (version: ProjectFileModelVersion) => {
      if (!activeFilePath || version.projectId !== cloudBinding?.projectId) return;

      setSelectedProjectVersion(version.projectVersion);
      setPreviewingProjectVersion(version.projectVersion);
      try {
        await onPreviewProjectVersion({
          sourceCode: version.sourceCode,
          inputPath: version.renderTargetPath,
          displayTargetPath: activeFilePath,
          files: version.files,
        });
      } catch (error) {
        console.error('Failed to preview historical project version', error);
        toast.error(`v${version.modelVersion} 预览渲染失败`);
      } finally {
        setPreviewingProjectVersion((previewing) =>
          previewing === version.projectVersion ? null : previewing
        );
      }
    },
    [activeFilePath, cloudBinding?.projectId, onPreviewProjectVersion]
  );

  const currentModelVersion = versions[0]?.modelVersion ?? null;
  const sidebarWidth = 208;

  return (
    <>
      <aside
        className="project-workspace-sidebar-shell workspace-under-header relative flex h-full min-h-0 shrink-0"
        style={{
          width: collapsed ? 0 : sidebarWidth,
          zIndex: collapsed ? 30 : undefined,
        }}
        data-collapsed={collapsed}
        data-testid="project-workspace-sidebar"
      >
        <div
          ref={(node) => {
            if (node) node.inert = collapsed;
          }}
          className="h-full min-h-0 min-w-0 flex-1 overflow-hidden"
          aria-hidden={collapsed}
        >
          <div
            className="project-workspace-sidebar-panel flex h-full min-h-0 shrink-0 overflow-hidden"
            style={{ width: sidebarWidth }}
          >
            <nav
              className="flex h-full min-h-0 w-full shrink-0 flex-col items-center overflow-visible border-r border-[var(--border-subtle)]"
              aria-label="项目"
            >
              <div
                className="flex w-full shrink-0 items-center justify-between gap-1 px-3 pb-2 pt-3"
                data-testid="project-rail-header"
              >
                {projectSelectionMode ? (
                  <span className="min-w-0 truncate text-xs font-semibold text-[var(--text-secondary)]">
                    已选 {selectedProjects.length}
                  </span>
                ) : null}
                {projectSelectionMode ? (
                  <span className="flex shrink-0 items-center gap-0.5">
                    <button
                      type="button"
                      className="flex h-6 w-6 items-center justify-center rounded text-[var(--text-tertiary)] hover:bg-[var(--bg-tertiary)]"
                      title="全选 / 取消全选"
                      aria-label="全选项目"
                      disabled={deletingSelectedProjects}
                      onClick={() =>
                        setSelectedProjectIds(
                          selectedProjects.length === visibleProjects.length
                            ? new Set()
                            : new Set(visibleProjects.map(({ id }) => id))
                        )
                      }
                    >
                      <TbCheckbox size={14} />
                    </button>
                    <button
                      type="button"
                      className="flex h-6 w-6 items-center justify-center rounded text-[var(--status-error)] transition-colors hover:bg-[var(--bg-tertiary)] disabled:cursor-not-allowed disabled:opacity-35"
                      title="删除已选项目"
                      aria-label="删除已选项目"
                      disabled={selectedProjects.length === 0 || deletingSelectedProjects}
                      onClick={() => void handleDeleteSelectedProjects()}
                      data-testid="delete-selected-projects"
                    >
                      {deletingSelectedProjects ? (
                        <TbLoader2
                          size={14}
                          className="motion-safe:animate-spin motion-reduce:animate-none"
                          aria-hidden="true"
                        />
                      ) : (
                        <TbTrash size={14} aria-hidden="true" />
                      )}
                    </button>
                    <button
                      type="button"
                      className="flex h-6 w-6 items-center justify-center rounded text-[var(--text-tertiary)] transition-colors hover:bg-[var(--bg-tertiary)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-35"
                      title="退出多选"
                      aria-label="退出多选"
                      disabled={deletingSelectedProjects}
                      onClick={exitProjectSelectionMode}
                      data-testid="exit-project-selection"
                    >
                      <TbX size={14} aria-hidden="true" />
                    </button>
                  </span>
                ) : (
                  <ProjectRailControls
                    projects={visibleProjects}
                    activeProjectPath={activeFilePath}
                    sortMode={projectSortMode}
                    sortDirection={projectSortDirection}
                    onCreate={onCreateProject}
                    onSort={(mode, direction) => {
                      setProjectSortMode(mode);
                      setProjectSortDirection(direction);
                      writeProjectSortMode(projectOrderScope, mode);
                      writeProjectSortDirection(projectOrderScope, mode, direction);
                    }}
                    onSelect={onProjectClick}
                    onRename={handleRenameProject}
                    onDelete={handleDeleteProject}
                    onDeleteMany={confirmAndDeleteProjects}
                    deletingIds={deletingProjectIds}
                  />
                )}
              </div>
              <div
                ref={projectRailListRef}
                className="flex min-h-0 w-full flex-1 flex-col gap-1 overflow-x-hidden overflow-y-auto px-2 pb-3 [scrollbar-gutter:stable]"
                data-testid="project-rail-list"
              >
                <DndContext
                  sensors={sortingSensors}
                  collisionDetection={closestCenter}
                  modifiers={[restrictToVerticalAxis]}
                  onDragEnd={handleProjectDragEnd}
                >
                  <SortableContext items={visibleProjectIds} strategy={verticalListSortingStrategy}>
                    {railProjects.map(({ id, path, updatedAt, createdAt }) => (
                      <ProjectRailItem
                        key={id}
                        sortableId={id}
                        fileId={id}
                        path={path}
                        updatedAt={updatedAt}
                        createdAt={createdAt}
                        dateMode={projectSortMode === 'created' ? 'created' : 'updated'}
                        active={path === activeFilePath}
                        isRenderTarget={path === renderTargetPath}
                        selectionMode={projectSelectionMode}
                        selected={selectedProjectIds.has(id)}
                        thumbnailGenerationEnabled={!collapsed && !deletingProjectIds.has(id)}
                        onClick={() =>
                          !deletingProjectIds.has(id) &&
                          (projectSelectionMode ? toggleProjectSelection(id) : onProjectClick(path))
                        }
                        onEnterSelectionMode={() => enterProjectSelectionMode(id)}
                        onRename={(newName) => void handleRenameProject(id, newName)}
                        onDelete={() => void handleDeleteProject(id, path)}
                        onSetRenderTarget={() => onSetRenderTarget(path)}
                      />
                    ))}
                  </SortableContext>
                </DndContext>
              </div>
              {authSession && shouldShowCloudStorageUsage(cloudStorageUsage) ? (
                <div
                  className="flex w-full shrink-0 justify-center px-3 pb-3 pt-1"
                  data-testid="cloud-storage-usage-dock"
                >
                  <div
                    className="w-full px-1 py-2"
                    style={{
                      borderColor: 'var(--border-subtle)',
                      background: 'var(--bg-secondary)',
                    }}
                    data-testid="cloud-storage-usage"
                    title="云项目 MySQL 数据与 OSS 图片的总存储占用，1 MB = 1024 KB"
                  >
                    <div className="flex items-center gap-1 text-[10px] font-medium text-[var(--text-secondary)]">
                      <TbCloud size={12} aria-hidden="true" />
                      <span>总存储</span>
                    </div>
                    <div className="mt-1 truncate text-[10px] tabular-nums text-[var(--text-tertiary)]">
                      {`${formatCloudStorageBytes(cloudStorageUsage.usedBytes)} / ${formatCloudStorageBytes(cloudStorageUsage.quotaBytes)}`}
                    </div>
                    <div
                      className="mt-1.5 flex h-1 overflow-hidden rounded-full bg-[var(--bg-tertiary)]"
                      role="progressbar"
                      aria-label="用户总存储空间占用"
                      aria-valuemin={0}
                      aria-valuemax={cloudStorageUsage.quotaBytes}
                      aria-valuenow={cloudStorageUsage.usedBytes}
                    >
                      <div
                        className="h-full bg-[var(--color-info)] transition-[width]"
                        style={{
                          width: `${
                            cloudStorageBreakdownPercent(
                              cloudStorageUsage.mysqlBytes,
                              cloudStorageUsage.ossBytes,
                              cloudStorageUsage.quotaBytes
                            ).mysql
                          }%`,
                        }}
                      />
                      <div
                        className="h-full bg-[var(--accent-primary)] transition-[width]"
                        style={{
                          width: `${
                            cloudStorageBreakdownPercent(
                              cloudStorageUsage.mysqlBytes,
                              cloudStorageUsage.ossBytes,
                              cloudStorageUsage.quotaBytes
                            ).oss
                          }%`,
                        }}
                      />
                    </div>
                  </div>
                </div>
              ) : null}
            </nav>
          </div>
        </div>
      </aside>
      {headingHost
        ? createPortal(
            <div className="flex min-w-0 items-center gap-1.5" title={activeProjectName}>
              <h2 className="truncate text-sm font-semibold text-[var(--text-primary)]">
                {activeProjectName}
              </h2>
              {cloudBinding ? (
                <TbCloudCheck
                  size={14}
                  className="shrink-0 text-[var(--color-success)]"
                  aria-label="云端项目"
                />
              ) : null}
            </div>,
            headingHost
          )
        : null}
      {navigationHost
        ? createPortal(
            <ProjectConversationNavigation
              projectName={activeProjectName}
              conversationCount={conversations.length}
              conversationsLoading={showConversationsLoading}
              currentModelVersion={currentModelVersion}
              tab={tab}
              onTabChange={setTab}
            >
              <div className="min-h-0 flex-1 overflow-hidden">
                {tab === 'conversations' ? (
                  <div className="flex h-full min-h-0 flex-col">
                    <div className="shrink-0 p-3 pb-2">
                      {conversationSelectionMode ? (
                        <div
                          className="flex h-8 items-center justify-between gap-2 rounded-lg border px-2"
                          style={{
                            borderColor: 'var(--border-primary)',
                            background: 'var(--bg-primary)',
                          }}
                          data-testid="conversation-selection-toolbar"
                        >
                          <span
                            className="min-w-0 truncate text-xs font-medium text-[var(--text-secondary)]"
                            data-testid="conversation-selection-count"
                          >
                            已选 {selectedConversations.length}
                          </span>
                          <span className="flex shrink-0 items-center gap-0.5">
                            <button
                              type="button"
                              className="flex h-6 w-6 items-center justify-center rounded text-[var(--status-error)] transition-colors hover:bg-[var(--bg-tertiary)] disabled:cursor-not-allowed disabled:opacity-35"
                              title="删除已选对话"
                              aria-label="删除已选对话"
                              disabled={
                                selectedConversations.length === 0 || deletingSelectedConversations
                              }
                              onClick={() => void handleDeleteSelectedConversations()}
                              data-testid="delete-selected-conversations"
                            >
                              {deletingSelectedConversations ? (
                                <TbLoader2
                                  size={14}
                                  className="motion-safe:animate-spin motion-reduce:animate-none"
                                  aria-hidden="true"
                                />
                              ) : (
                                <TbTrash size={14} aria-hidden="true" />
                              )}
                            </button>
                            <button
                              type="button"
                              className="flex h-6 w-6 items-center justify-center rounded text-[var(--text-tertiary)] transition-colors hover:bg-[var(--bg-tertiary)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-35"
                              title="退出多选"
                              aria-label="退出对话多选"
                              disabled={deletingSelectedConversations}
                              onClick={exitConversationSelectionMode}
                              data-testid="exit-conversation-selection"
                            >
                              <TbX size={14} aria-hidden="true" />
                            </button>
                          </span>
                        </div>
                      ) : (
                        <button
                          type="button"
                          className="flex h-8 w-full items-center justify-center gap-1.5 rounded-lg border text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-tertiary)]"
                          style={{
                            borderColor: 'var(--border-primary)',
                            background: 'var(--bg-primary)',
                          }}
                          onClick={() => {
                            setTab(null);
                            onNewConversation();
                          }}
                        >
                          <TbPlus size={14} />
                          新对话
                        </button>
                      )}
                    </div>
                    <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
                      <ConversationListState
                        isLoading={showConversationsLoading && conversations.length === 0}
                        isEmpty={!conversationsLoading && conversations.length === 0}
                        loadingLabel="正在载入项目对话…"
                        emptyTitle="这个项目还没有对话"
                        emptyDescription="新对话只属于当前 SCAD 项目"
                      />
                      {conversations.length > 0 ? (
                        <DndContext
                          sensors={sortingSensors}
                          collisionDetection={closestCenter}
                          modifiers={[restrictToVerticalAxis]}
                          onDragEnd={handleConversationDragEnd}
                        >
                          <SortableContext
                            items={orderedConversationIds}
                            strategy={verticalListSortingStrategy}
                          >
                            {orderedConversations.map((conversation) => (
                              <SortableConversationItem
                                key={conversation.conversationId}
                                conversation={conversation}
                                active={conversation.conversationId === activeConversationId}
                                selectionMode={conversationSelectionMode}
                                selected={selectedConversationIds.has(conversation.conversationId)}
                                onLoad={() => {
                                  setTab(null);
                                  onLoadConversation(conversation.conversationId);
                                }}
                                onDelete={() =>
                                  void handleDeleteConversation(conversation.conversationId)
                                }
                                onEnterSelectionMode={() =>
                                  enterConversationSelectionMode(conversation.conversationId)
                                }
                                onToggleSelection={() =>
                                  toggleConversationSelection(conversation.conversationId)
                                }
                              />
                            ))}
                          </SortableContext>
                        </DndContext>
                      ) : null}
                    </div>
                  </div>
                ) : null}

                {tab === 'versions' ? (
                  <div className="flex h-full min-h-0 flex-col">
                    <div className="flex shrink-0 items-center justify-between px-3 py-2 text-[10px] text-[var(--text-tertiary)]">
                      <span>仅记录当前 SCAD 项目的模型变化</span>
                      <IconButton size="sm" title="刷新版本" onClick={() => void refreshVersions()}>
                        <TbRefresh size={13} />
                      </IconButton>
                    </div>
                    <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
                      {versionsLoading && versions.length === 0 ? (
                        <div
                          role="status"
                          className="flex items-center justify-center gap-2 px-3 py-8 text-xs text-[var(--text-tertiary)]"
                        >
                          <TbLoader2
                            size={14}
                            className="motion-safe:animate-spin"
                            aria-hidden="true"
                          />
                          正在载入历史版本…
                        </div>
                      ) : null}
                      {versions.map((version, index) => {
                        const current = index === 0;
                        const selected = selectedProjectVersion === version.projectVersion;
                        const previewing = previewingProjectVersion === version.projectVersion;
                        return (
                          <div
                            key={version.projectVersion}
                            className="group relative mb-1 rounded-lg border p-2 transition-[background-color,border-color,box-shadow]"
                            style={{
                              borderColor: selected
                                ? 'var(--accent-primary)'
                                : current
                                  ? 'color-mix(in srgb, var(--color-success) 45%, transparent)'
                                  : 'var(--border-subtle)',
                              background: selected
                                ? 'color-mix(in srgb, var(--accent-primary) 10%, var(--bg-primary))'
                                : current
                                  ? 'var(--bg-tertiary)'
                                  : 'transparent',
                              boxShadow: selected ? '0 0 0 1px var(--accent-primary)' : 'none',
                            }}
                            data-selected={selected ? 'true' : 'false'}
                          >
                            <button
                              type="button"
                              className="flex w-full items-stretch gap-2 text-left"
                              aria-pressed={selected}
                              title={`预览 v${version.modelVersion}`}
                              onClick={() => {
                                setTab(null);
                                void handlePreviewVersion(version);
                              }}
                            >
                              <span
                                className={`flex min-w-0 flex-1 flex-col py-0.5 ${
                                  current ? '' : 'pb-5'
                                }`}
                              >
                                <span className="flex flex-wrap items-center gap-1">
                                  <span className="text-xs font-semibold text-[var(--text-primary)]">
                                    v{version.modelVersion}
                                  </span>
                                  {current ? (
                                    <span className="rounded bg-[var(--bg-elevated)] px-1.5 py-0.5 text-[9px] text-[var(--color-success)]">
                                      当前
                                    </span>
                                  ) : null}
                                  {selected ? (
                                    <span className="flex items-center gap-0.5 rounded bg-[var(--accent-primary)] px-1.5 py-0.5 text-[8px] font-medium text-[var(--text-inverse)]">
                                      {previewing ? (
                                        <TbLoader2
                                          className="motion-safe:animate-spin"
                                          size={9}
                                          aria-hidden="true"
                                        />
                                      ) : (
                                        <TbCheck size={9} aria-hidden="true" />
                                      )}
                                      {previewing ? '渲染中' : '预览中'}
                                    </span>
                                  ) : null}
                                </span>
                                <span className="mt-1 text-[9px] text-[var(--text-tertiary)]">
                                  {formatRelativeTime(version.createdAt)}
                                </span>
                              </span>
                              <VersionModelThumbnail
                                version={version}
                                sceneStyle={versionPreviewSceneStyle}
                                useModelColors={settings.viewer.showModelColors}
                              />
                            </button>
                            {!current ? (
                              <button
                                type="button"
                                className="absolute bottom-2 left-2 z-10 flex items-center gap-1 text-[10px] font-medium text-[var(--accent-primary)]"
                                disabled={restoringVersion !== null}
                                title={`将 v${version.modelVersion} 恢复为新版本`}
                                onClick={() => void handleRestoreVersion(version)}
                              >
                                <TbRestore size={12} />
                                {restoringVersion === version.modelVersion ? '恢复中…' : '恢复'}
                              </button>
                            ) : null}
                          </div>
                        );
                      })}
                      {!versionsLoading && versions.length === 0 ? (
                        <div className="px-3 py-8 text-center text-xs text-[var(--text-tertiary)]">
                          暂无已同步的模型版本
                        </div>
                      ) : null}
                    </div>
                  </div>
                ) : null}
              </div>
            </ProjectConversationNavigation>,
            navigationHost
          )
        : null}
    </>
  );
}
