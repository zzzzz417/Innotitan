import { useState, useRef, useEffect } from 'react';
import { TbPlayerPlayFilled, TbFile, TbCube } from 'react-icons/tb';
import * as ContextMenu from '@radix-ui/react-context-menu';
import { useProjectStore } from '../../stores/projectStore';
import { getPlatform } from '../../platform';
import { isOpenScadProjectFilePath } from '../../../../../packages/shared/src/openscadProjectFiles';
import { t } from '../../i18n';
import { useRenderThumbnail } from './useRenderThumbnail';

interface FileTreeItemProps {
  name: string;
  fullPath: string;
  isActive: boolean;
  isDirty: boolean;
  isRenderTarget: boolean;
  pendingRename?: boolean;
  isDragging?: boolean;
  onClick: () => void;
  onRename: (oldPath: string, newName: string) => void;
  onDelete: (path: string) => void;
  onSetRenderTarget: (path: string) => void;
  onRenameComplete?: () => void;
  onCreateFile?: () => void;
  onCreateFolder?: () => void;
  onDragStart?: () => void;
  onDragEnd?: () => void;
}

export function FileTreeItem({
  name,
  fullPath,
  isActive,
  isDirty,
  isRenderTarget,
  pendingRename,
  isDragging,
  onClick,
  onRename,
  onDelete,
  onSetRenderTarget,
  onRenameComplete,
  onCreateFile,
  onCreateFolder,
  onDragStart,
  onDragEnd,
}: FileTreeItemProps) {
  const projectRoot = useProjectStore((s) => s.projectRoot);
  const [isRenaming, setIsRenaming] = useState(false);
  const [renameValue, setRenameValue] = useState(name);
  const inputRef = useRef<HTMLInputElement>(null);
  const { thumbnailSrc, isGenerating, isRendering } = useRenderThumbnail(fullPath);
  const isRenderable = isOpenScadProjectFilePath(fullPath);
  const renderStatus = isRendering
    ? t('fileTree.thumbnailRendering')
    : thumbnailSrc
      ? t('fileTree.thumbnailGenerated')
      : isGenerating
        ? t('fileTree.thumbnailGenerating')
        : t('fileTree.thumbnailPending');

  const startRename = () => {
    setRenameValue(name);
    setIsRenaming(true);
  };

  // Enter rename mode immediately when this file was just created.
  useEffect(() => {
    if (pendingRename) {
      setRenameValue(name);
      setIsRenaming(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingRename]);

  // Auto-focus and select filename (without extension) when entering rename mode.
  // Must only depend on isRenaming — depending on renameValue would re-select on
  // every keystroke, clobbering the user's input.
  useEffect(() => {
    if (isRenaming && inputRef.current) {
      inputRef.current.focus();
      const dotIndex = name.lastIndexOf('.');
      inputRef.current.setSelectionRange(0, dotIndex > 0 ? dotIndex : name.length);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isRenaming]);

  const commitRename = () => {
    const trimmed = renameValue.trim();
    if (trimmed && trimmed !== name) {
      onRename(fullPath, trimmed);
    }
    setIsRenaming(false);
    onRenameComplete?.();
  };

  if (isRenaming) {
    return (
      <input
        ref={inputRef}
        value={renameValue}
        onChange={(e) => setRenameValue(e.target.value)}
        onBlur={commitRename}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            commitRename();
          }
          if (e.key === 'Escape') {
            setRenameValue(name);
            setIsRenaming(false);
            onRenameComplete?.();
          }
        }}
        className="w-full px-2 py-1 text-xs rounded"
        style={{
          backgroundColor: 'var(--bg-primary)',
          color: 'var(--text-primary)',
          border: '1px solid var(--accent-primary)',
          outline: 'none',
        }}
        data-testid="rename-input"
      />
    );
  }

  return (
    <ContextMenu.Root>
      <ContextMenu.Trigger asChild>
        {/* eslint-disable-next-line no-restricted-syntax -- tree item row with custom layout; not a standard action button */}
        <button
          draggable={true}
          onClick={() => {
            onClick();
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              startRename();
            }
          }}
          onDragStart={(e) => {
            e.dataTransfer.effectAllowed = 'move';
            e.dataTransfer.setData('text/x-file-tree-node', fullPath);
            onDragStart?.();
          }}
          onDragEnd={() => onDragEnd?.()}
          className="group relative flex min-h-16 w-full items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-[var(--bg-elevated)]"
          style={{
            backgroundColor: isActive
              ? 'color-mix(in srgb, var(--accent-primary) 13%, var(--bg-secondary))'
              : 'transparent',
            color: isActive ? 'var(--text-primary)' : 'var(--text-secondary)',
            opacity: isDragging ? 0.4 : 1,
          }}
          title={name}
          aria-label={name}
        >
          <span
            className="relative flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-md border"
            style={{
              backgroundColor: 'color-mix(in srgb, var(--bg-primary) 76%, var(--bg-elevated))',
              borderColor: thumbnailSrc ? 'var(--border-secondary)' : 'var(--border-subtle)',
            }}
            data-testid={thumbnailSrc ? 'file-thumbnail' : 'file-thumbnail-placeholder'}
          >
            {thumbnailSrc ? (
              <img
                src={thumbnailSrc}
                alt=""
                className="h-full w-full object-cover"
                draggable={false}
              />
            ) : (
              <>
                <span
                  aria-hidden="true"
                  className="absolute inset-0 opacity-50"
                  style={{
                    backgroundImage:
                      'linear-gradient(var(--border-subtle) 1px, transparent 1px), linear-gradient(90deg, var(--border-subtle) 1px, transparent 1px)',
                    backgroundPosition: 'center',
                    backgroundSize: '11px 11px',
                  }}
                />
                {isRenderable ? (
                  <TbCube
                    aria-hidden="true"
                    size={21}
                    strokeWidth={1.6}
                    style={{ color: 'var(--text-tertiary)', position: 'relative' }}
                  />
                ) : (
                  <TbFile
                    aria-hidden="true"
                    size={19}
                    strokeWidth={1.6}
                    style={{ color: 'var(--text-tertiary)', position: 'relative' }}
                  />
                )}
              </>
            )}
            {(isRendering || isGenerating) && (
              <span
                aria-hidden="true"
                className="absolute right-1 top-1 h-2 w-2 animate-pulse rounded-full"
                style={{ backgroundColor: 'var(--accent-primary)' }}
              />
            )}
          </span>
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="flex min-w-0 items-center gap-1">
              <span
                className="truncate text-xs font-semibold"
                style={{ color: isActive ? 'var(--accent-primary)' : 'var(--text-secondary)' }}
              >
                {name}
              </span>
              {isDirty && getPlatform().capabilities.hasFileSystem && (
                <span
                  className="h-1.5 w-1.5 shrink-0 rounded-full"
                  style={{ backgroundColor: 'var(--accent-primary)' }}
                  title={t('fileTree.unsavedChanges')}
                />
              )}
            </span>
            <span className="flex min-w-0 items-center gap-1.5">
              <span
                aria-hidden="true"
                className={`h-[5px] w-[5px] shrink-0 rounded-full${
                  isRendering || isGenerating ? ' animate-pulse' : ''
                }`}
                style={{
                  backgroundColor:
                    isRendering || isGenerating
                      ? 'var(--accent-primary)'
                      : thumbnailSrc
                        ? 'var(--color-success)'
                        : 'var(--text-tertiary)',
                }}
              />
              <span
                className="truncate text-[10px] leading-4"
                style={{ color: 'var(--text-tertiary)' }}
              >
                {renderStatus}
                {isRenderTarget && ` · ${t('fileTree.currentModel')}`}
              </span>
            </span>
          </span>
          {isRenderTarget && (
            <div
              title={t('fileTree.renderTarget')}
              className="flex h-6 w-5 shrink-0 items-center justify-center"
              style={{ color: 'var(--accent-primary)' }}
            >
              <TbPlayerPlayFilled size={12} />
            </div>
          )}
        </button>
      </ContextMenu.Trigger>

      <ContextMenu.Portal>
        <ContextMenu.Content
          className="min-w-[160px] rounded-md p-1 shadow-lg"
          style={{
            backgroundColor: 'var(--bg-secondary)',
            border: '1px solid var(--border-primary)',
            zIndex: 1000,
          }}
        >
          {onCreateFile && (
            <ContextMenu.Item
              className="flex items-center px-3 py-1.5 text-xs rounded cursor-pointer outline-none"
              style={{ color: 'var(--text-secondary)' }}
              onSelect={onCreateFile}
              onMouseEnter={(e) => {
                e.currentTarget.style.backgroundColor = 'var(--bg-tertiary)';
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.backgroundColor = 'transparent';
              }}
            >
              {t('fileTree.newFile')}
            </ContextMenu.Item>
          )}
          {onCreateFolder && (
            <ContextMenu.Item
              className="flex items-center px-3 py-1.5 text-xs rounded cursor-pointer outline-none"
              style={{ color: 'var(--text-secondary)' }}
              onSelect={onCreateFolder}
              onMouseEnter={(e) => {
                e.currentTarget.style.backgroundColor = 'var(--bg-tertiary)';
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.backgroundColor = 'transparent';
              }}
            >
              {t('fileTree.newFolder')}
            </ContextMenu.Item>
          )}
          {(onCreateFile || onCreateFolder) && (
            <ContextMenu.Separator
              style={{ height: '1px', backgroundColor: 'var(--border-subtle)', margin: '4px 0' }}
            />
          )}
          {!isRenderTarget && (
            <ContextMenu.Item
              className="flex items-center px-3 py-1.5 text-xs rounded cursor-pointer outline-none"
              style={{ color: 'var(--text-secondary)' }}
              onSelect={() => onSetRenderTarget(fullPath)}
              onMouseEnter={(e) => {
                e.currentTarget.style.backgroundColor = 'var(--bg-tertiary)';
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.backgroundColor = 'transparent';
              }}
            >
              {t('fileTree.setRenderTarget')}
            </ContextMenu.Item>
          )}
          <ContextMenu.Item
            className="flex items-center px-3 py-1.5 text-xs rounded cursor-pointer outline-none"
            style={{ color: 'var(--text-secondary)' }}
            onSelect={startRename}
            onMouseEnter={(e) => {
              e.currentTarget.style.backgroundColor = 'var(--bg-tertiary)';
            }}
            onMouseLeave={(e) => {
              e.currentTarget.style.backgroundColor = 'transparent';
            }}
          >
            {t('fileTree.rename')}
          </ContextMenu.Item>
          <ContextMenu.Separator
            style={{ height: '1px', backgroundColor: 'var(--border-subtle)', margin: '4px 0' }}
          />
          <ContextMenu.Item
            className="flex items-center px-3 py-1.5 text-xs rounded cursor-pointer outline-none"
            style={{ color: 'var(--text-secondary)' }}
            onSelect={() => navigator.clipboard.writeText(fullPath)}
            onMouseEnter={(e) => {
              e.currentTarget.style.backgroundColor = 'var(--bg-tertiary)';
            }}
            onMouseLeave={(e) => {
              e.currentTarget.style.backgroundColor = 'transparent';
            }}
          >
            {t('fileTree.copyPath')}
          </ContextMenu.Item>
          {projectRoot && (
            <ContextMenu.Item
              className="flex items-center px-3 py-1.5 text-xs rounded cursor-pointer outline-none"
              style={{ color: 'var(--text-secondary)' }}
              onSelect={() => navigator.clipboard.writeText(`${projectRoot}/${fullPath}`)}
              onMouseEnter={(e) => {
                e.currentTarget.style.backgroundColor = 'var(--bg-tertiary)';
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.backgroundColor = 'transparent';
              }}
            >
              {t('fileTree.copyAbsolutePath')}
            </ContextMenu.Item>
          )}
          <ContextMenu.Separator
            style={{ height: '1px', backgroundColor: 'var(--border-subtle)', margin: '4px 0' }}
          />
          <ContextMenu.Item
            className="flex items-center px-3 py-1.5 text-xs rounded cursor-pointer outline-none"
            style={{ color: 'var(--status-error)' }}
            onSelect={() => onDelete(fullPath)}
            onMouseEnter={(e) => {
              e.currentTarget.style.backgroundColor = 'var(--bg-tertiary)';
            }}
            onMouseLeave={(e) => {
              e.currentTarget.style.backgroundColor = 'transparent';
            }}
          >
            {t('common.delete')}
          </ContextMenu.Item>
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  );
}
