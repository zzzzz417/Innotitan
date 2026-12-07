import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  TbBox,
  TbSearch,
  TbPencil,
  TbTrash,
  TbCheckbox,
  TbLoader2,
  TbCheck,
  TbLayoutGrid,
  TbPlus,
  TbArrowsSort,
  TbSortAscending,
  TbSortDescending,
  TbX,
} from 'react-icons/tb';
import { useWebProjectThumbnail } from '@ui/components/FileTree/useWebProjectThumbnail';
import {
  PROJECT_SORT_OPTIONS,
  type ProjectSortDirection,
  type ProjectSortMode,
} from './projectListSort.web';

interface ProjectChoice {
  id: string;
  path: string;
  name: string;
  updatedAt?: number;
  createdAt?: number;
}

interface ProjectRailControlsProps {
  projects: readonly ProjectChoice[];
  activeProjectPath: string | null;
  sortMode: ProjectSortMode;
  sortDirection: ProjectSortDirection;
  onCreate: () => void | Promise<unknown>;
  onSort: (mode: ProjectSortMode, direction: ProjectSortDirection) => void;
  onSelect: (path: string) => void;
  onRename: (id: string, name: string) => Promise<void>;
  onDelete: (id: string, path: string) => Promise<void>;
  /** Confirm and delete several projects; resolves true when all were deleted. */
  onDeleteMany: (
    projects: readonly ProjectChoice[],
    onDeleted?: (id: string) => void
  ) => Promise<boolean>;
  deletingIds: ReadonlySet<string>;
}

const controlClass =
  'flex h-6 w-6 shrink-0 items-center justify-center rounded text-[var(--text-tertiary)] transition-colors hover:bg-[var(--bg-tertiary)] hover:text-[var(--accent-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)] aria-expanded:bg-[var(--bg-tertiary)] aria-expanded:text-[var(--accent-primary)]';

function ProjectChoiceCard({
  project,
  active,
  deleting,
  selecting,
  selected,
  onSelect,
  onToggle,
  onRename,
  onDelete,
  dateMode,
}: {
  project: ProjectChoice;
  active: boolean;
  deleting: boolean;
  selecting: boolean;
  selected: boolean;
  onSelect: () => void;
  onToggle: () => void;
  onRename: (name: string) => Promise<void>;
  onDelete: () => void;
  dateMode: 'created' | 'updated';
}) {
  const { thumbnailSrc, setVisibilityNode } = useWebProjectThumbnail(project.path, { active });
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(project.name);
  const [saving, setSaving] = useState(false);
  const displayedAt = dateMode === 'created' ? project.createdAt : project.updatedAt;
  const dateLabel = dateMode === 'created' ? '创建' : '更新';
  return (
    <div
      ref={setVisibilityNode}
      className="group relative min-w-0 self-start overflow-hidden rounded-md border"
      style={{
        borderColor: (selecting ? selected : active)
          ? 'var(--accent-primary)'
          : 'var(--border-subtle)',
        background: (selecting ? selected : active) ? 'var(--bg-tertiary)' : undefined,
      }}
    >
      <button
        type="button"
        className="block w-full min-w-0 text-left text-xs text-[var(--text-secondary)] focus-visible:outline focus-visible:outline-[var(--accent-primary)] disabled:opacity-50"
        title={`${project.name} · ${project.path}`}
        aria-label={selecting ? `勾选项目 ${project.name}` : `选择项目 ${project.name}`}
        aria-current={!selecting && active ? 'page' : undefined}
        aria-pressed={selecting ? selected : undefined}
        disabled={deleting}
        onClick={selecting ? onToggle : onSelect}
        data-testid="project-quick-select-item"
      >
        <span
          className="flex aspect-square w-full items-center justify-center overflow-hidden bg-[var(--bg-primary)]"
          aria-hidden="true"
        >
          {thumbnailSrc ? (
            <img
              src={thumbnailSrc}
              alt=""
              loading="lazy"
              decoding="async"
              draggable={false}
              className="h-full w-full object-cover"
            />
          ) : (
            <TbBox size={30} className="text-[var(--text-tertiary)]" />
          )}
        </span>
        <span className="block min-w-0 px-2 py-2">
          <span className="block truncate font-medium text-[var(--text-primary)]">
            {project.name}
          </span>
          <span className="mt-1 block truncate text-[10px] text-[var(--text-tertiary)]">
            {displayedAt
              ? `${dateLabel} · ${new Date(displayedAt).toLocaleString('zh-CN', {
                  month: 'numeric',
                  day: 'numeric',
                  hour: '2-digit',
                  minute: '2-digit',
                })}`
              : '本地项目'}
          </span>
        </span>
      </button>
      {selecting ? (
        <span
          className="pointer-events-none absolute left-1.5 top-1.5 flex h-5 w-5 items-center justify-center rounded-md border shadow-sm"
          style={{
            background: selected
              ? 'var(--accent-primary)'
              : 'color-mix(in srgb, var(--bg-elevated) 88%, transparent)',
            borderColor: selected ? 'var(--accent-primary)' : 'var(--border-primary)',
            color: selected ? 'var(--text-inverse)' : 'transparent',
          }}
          aria-hidden="true"
          data-testid="project-quick-select-indicator"
        >
          <TbCheck size={13} strokeWidth={2.6} />
        </span>
      ) : editing ? (
        <form
          className="absolute inset-x-0 bottom-0 flex min-w-0 gap-1 bg-[var(--bg-elevated)] p-1"
          onSubmit={async (event) => {
            event.preventDefault();
            if (!name.trim() || saving) return;
            setSaving(true);
            try {
              await onRename(name.trim());
              setEditing(false);
            } finally {
              setSaving(false);
            }
          }}
        >
          <input
            autoFocus
            aria-label={`项目名称 ${project.name}`}
            value={name}
            maxLength={100}
            disabled={saving}
            onChange={(event) => setName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.stopPropagation();
                setEditing(false);
              }
            }}
            className="w-full min-w-0 rounded border border-[var(--border-primary)] bg-[var(--bg-primary)] px-1 py-1 text-xs text-[var(--text-primary)]"
          />
          <button
            type="submit"
            className={controlClass}
            disabled={saving || !name.trim()}
            aria-label="保存项目名称"
          >
            <TbCheck size={14} />
          </button>
        </form>
      ) : (
        <span className="absolute right-1 top-1 flex gap-0.5 rounded bg-[var(--bg-elevated)] shadow-sm opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100">
          <button
            type="button"
            className={controlClass}
            disabled={deleting}
            aria-label={`重命名项目 ${project.name}`}
            onClick={() => {
              setName(project.name);
              setEditing(true);
            }}
          >
            <TbPencil size={14} />
          </button>
          <button
            type="button"
            className={controlClass}
            disabled={deleting}
            aria-label={`删除项目 ${project.name}`}
            onClick={onDelete}
          >
            {deleting ? (
              <TbLoader2 size={14} className="motion-safe:animate-spin" />
            ) : (
              <TbTrash size={14} />
            )}
          </button>
        </span>
      )}
    </div>
  );
}

export function ProjectRailControls({
  projects,
  activeProjectPath,
  sortMode,
  sortDirection,
  onCreate,
  onSort,
  onSelect,
  onRename,
  onDelete,
  onDeleteMany,
  deletingIds,
}: ProjectRailControlsProps) {
  const [query, setQuery] = useState('');
  const [selecting, setSelecting] = useState(false);
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [bulkDeleting, setBulkDeleting] = useState(false);
  const selectingRef = useRef(selecting);
  selectingRef.current = selecting;
  const normalizedQuery = query.trim().toLocaleLowerCase();
  const matches = projects.filter((project) =>
    `${project.name} ${project.path}`.toLocaleLowerCase().includes(normalizedQuery)
  );
  const [openPanel, setOpenPanel] = useState<'sort' | 'projects' | null>(null);
  const selectedProjects = projects.filter((project) => selectedIds.has(project.id));
  const allMatchesSelected =
    matches.length > 0 && matches.every((project) => selectedIds.has(project.id));
  const exitSelecting = () => {
    setSelecting(false);
    setSelectedIds(new Set());
  };
  const toggleSelected = (id: string) =>
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const deleteSelected = async () => {
    if (selectedProjects.length === 0 || bulkDeleting) return;
    setBulkDeleting(true);
    try {
      const deletedAll = await onDeleteMany(selectedProjects, (id) =>
        setSelectedIds((current) => {
          const next = new Set(current);
          next.delete(id);
          return next;
        })
      );
      if (deletedAll) exitSelecting();
    } finally {
      setBulkDeleting(false);
    }
  };
  const [position, setPosition] = useState({ left: 0, top: 0, maxHeight: 480 });
  const controlsRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const sortTriggerRef = useRef<HTMLButtonElement>(null);
  const projectsTriggerRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const panelWidth = openPanel === 'projects' ? 380 : 192;
  const SortIcon =
    sortMode === 'custom'
      ? TbArrowsSort
      : sortDirection === 'asc'
        ? TbSortAscending
        : TbSortDescending;
  const sortLabel =
    sortMode === 'custom'
      ? '自定义'
      : sortMode === 'updated'
        ? sortDirection === 'desc'
          ? '最近更新'
          : '最早更新'
        : sortMode === 'created'
          ? sortDirection === 'desc'
            ? '最近创建'
            : '最早创建'
          : sortDirection === 'asc'
            ? '名称 A–Z'
            : '名称 Z–A';
  const textControlClass =
    'flex h-7 items-center gap-1.5 rounded text-[11px] text-[var(--text-secondary)] hover:text-[var(--accent-primary)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent-primary)]';

  const closePanel = (restoreFocus = false) => {
    if (restoreFocus) {
      (openPanel === 'sort' ? sortTriggerRef : projectsTriggerRef).current?.focus();
    }
    setOpenPanel(null);
  };

  // Selection belongs to one opening of the project panel.
  useEffect(() => {
    if (openPanel === 'projects') return;
    setSelecting(false);
    setSelectedIds(new Set());
  }, [openPanel]);

  useLayoutEffect(() => {
    if (!openPanel) return;
    const placePanel = () => {
      const bounds = controlsRef.current?.parentElement?.getBoundingClientRect();
      if (!bounds) return;
      const top = bounds.bottom + 4;
      setPosition({
        left: Math.max(8, Math.min(bounds.left + 8, window.innerWidth - panelWidth - 8)),
        top,
        maxHeight: Math.max(80, Math.min(640, window.innerHeight - top - 12)),
      });
    };
    placePanel();
    window.addEventListener('resize', placePanel);
    return () => window.removeEventListener('resize', placePanel);
  }, [openPanel, panelWidth]);

  useEffect(() => {
    if (!openPanel) return;
    const trigger = (openPanel === 'sort' ? sortTriggerRef : projectsTriggerRef).current;
    const panel = panelRef.current;
    const selected = panel?.querySelector<HTMLButtonElement>(
      '[aria-checked="true"], [aria-current="page"]'
    );
    if (openPanel === 'projects') panel?.querySelector<HTMLInputElement>('input')?.focus();
    else (selected ?? panel?.querySelector<HTMLButtonElement>('button'))?.focus();
    selected?.scrollIntoView({ block: 'nearest' });

    const isInside = (target: EventTarget | null) =>
      target instanceof Node && (controlsRef.current?.contains(target) || panel?.contains(target));
    // A confirmation dialog (e.g. deleting from this panel) lives outside it; using that dialog
    // must not close the panel underneath.
    const modalOpen = () =>
      Array.from(document.querySelectorAll('[aria-modal="true"]')).some(
        (modal) => !panel?.contains(modal)
      );
    const dismissOutside = (event: Event) => {
      if (!isInside(event.target) && !modalOpen()) setOpenPanel(null);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && modalOpen()) return;
      if (event.key === 'Escape' && openPanel === 'projects' && selectingRef.current) {
        event.preventDefault();
        setSelecting(false);
        setSelectedIds(new Set());
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        setOpenPanel(null);
        trigger?.focus();
      }
      if (openPanel !== 'sort' || !panel?.contains(document.activeElement)) return;
      const options = Array.from(
        panel.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')
      );
      const current = options.indexOf(document.activeElement as HTMLButtonElement);
      let next: number | undefined;
      if (event.key === 'ArrowDown') next = (current + 1) % options.length;
      if (event.key === 'ArrowUp') next = (current - 1 + options.length) % options.length;
      if (event.key === 'Home') next = 0;
      if (event.key === 'End') next = options.length - 1;
      if (next !== undefined) {
        event.preventDefault();
        options[next]?.focus();
      }
    };
    document.addEventListener('pointerdown', dismissOutside, true);
    document.addEventListener('focusin', dismissOutside);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', dismissOutside, true);
      document.removeEventListener('focusin', dismissOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [openPanel]);

  return (
    <div
      ref={controlsRef}
      className="flex w-full shrink-0 flex-col gap-2"
      data-testid="project-rail-controls"
    >
      <div className="flex items-center justify-between">
        <span className="text-xs font-semibold text-[var(--text-primary)]">项目</span>
        <button
          type="button"
          className={`${textControlClass} text-[var(--accent-primary)]`}
          title="新建项目"
          aria-label="从项目栏顶部新建项目"
          onClick={() => {
            closePanel();
            void onCreate();
          }}
          data-testid="project-rail-header-create"
        >
          <TbPlus size={14} aria-hidden="true" />
          新建
        </button>
      </div>
      <div className="flex items-center justify-between">
        <button
          ref={sortTriggerRef}
          type="button"
          className={textControlClass}
          title="项目排序"
          aria-label="项目排序"
          aria-haspopup="menu"
          aria-expanded={openPanel === 'sort'}
          aria-controls={openPanel === 'sort' ? panelId : undefined}
          onClick={() => setOpenPanel((current) => (current === 'sort' ? null : 'sort'))}
          data-testid="project-sort-trigger"
        >
          {sortLabel}
          <SortIcon size={14} aria-hidden="true" />
        </button>
        <button
          ref={projectsTriggerRef}
          type="button"
          className={textControlClass}
          title="打开项目面板"
          aria-label="打开项目面板"
          aria-haspopup="dialog"
          aria-expanded={openPanel === 'projects'}
          aria-controls={openPanel === 'projects' ? panelId : undefined}
          onClick={() => setOpenPanel((current) => (current === 'projects' ? null : 'projects'))}
          data-testid="project-panel-trigger"
        >
          <TbLayoutGrid size={14} aria-hidden="true" />
          平铺
        </button>
      </div>
      {openPanel
        ? createPortal(
            <div
              ref={panelRef}
              id={panelId}
              role={openPanel === 'sort' ? 'menu' : 'dialog'}
              aria-label={openPanel === 'sort' ? '项目排序方式' : '选择项目'}
              className="fixed z-[100] flex flex-col overflow-hidden rounded-lg border shadow-lg"
              style={{
                left: position.left,
                top: position.top,
                width: panelWidth,
                maxWidth: 'calc(100vw - 16px)',
                maxHeight: position.maxHeight,
                background: 'var(--bg-elevated)',
                borderColor: 'var(--border-primary)',
              }}
              data-testid={
                openPanel === 'sort' ? 'project-sort-menu' : 'project-quick-select-panel'
              }
            >
              {openPanel === 'sort' ? (
                <div className="overflow-y-auto p-1">
                  {PROJECT_SORT_OPTIONS.map((option) => (
                    <button
                      key={`${option.mode}-${option.direction}`}
                      type="button"
                      role="menuitemradio"
                      aria-checked={sortMode === option.mode && sortDirection === option.direction}
                      className="flex w-full items-center justify-between gap-3 rounded px-2.5 py-2 text-left text-xs text-[var(--text-secondary)] outline-none hover:bg-[var(--bg-tertiary)] focus-visible:bg-[var(--bg-tertiary)]"
                      onClick={() => {
                        onSort(option.mode, option.direction);
                        closePanel(true);
                      }}
                      data-testid={`project-sort-${option.mode}-${option.direction}`}
                    >
                      <span>{option.label}</span>
                      {sortMode === option.mode && sortDirection === option.direction ? (
                        <TbCheck
                          size={13}
                          className="text-[var(--accent-primary)]"
                          aria-hidden="true"
                        />
                      ) : null}
                    </button>
                  ))}
                </div>
              ) : (
                <>
                  <header className="flex shrink-0 items-center justify-between border-b border-[var(--border-subtle)] px-3 py-2">
                    <h2 className="text-xs font-semibold text-[var(--text-primary)]">
                      项目{' '}
                      <span className="ml-1 font-normal tabular-nums text-[var(--text-tertiary)]">
                        {projects.length}
                      </span>
                    </h2>
                    <button
                      type="button"
                      className={controlClass}
                      aria-label="关闭项目选择面板"
                      onClick={() => closePanel(true)}
                    >
                      <TbX size={16} aria-hidden="true" />
                    </button>
                  </header>
                  <div className="flex items-center gap-2 border-b border-[var(--border-subtle)] px-3 py-2">
                    <TbSearch
                      size={14}
                      className="shrink-0 text-[var(--text-tertiary)]"
                      aria-hidden="true"
                    />
                    <input
                      type="search"
                      aria-label="搜索项目"
                      placeholder="搜索名称或文件路径"
                      value={query}
                      onChange={(event) => setQuery(event.target.value)}
                      className="min-w-0 flex-1 bg-transparent text-xs text-[var(--text-primary)] outline-none placeholder:text-[var(--text-tertiary)]"
                    />
                    <button
                      type="button"
                      className={`${controlClass} aria-pressed:bg-[var(--bg-tertiary)] aria-pressed:text-[var(--accent-primary)]`}
                      title={selecting ? '退出多选' : '多选管理'}
                      aria-label="多选管理项目"
                      aria-pressed={selecting}
                      disabled={bulkDeleting}
                      onClick={() => (selecting ? exitSelecting() : setSelecting(true))}
                      data-testid="project-quick-select-manage"
                    >
                      <TbCheckbox size={16} />
                    </button>
                  </div>
                  {selecting ? (
                    <div
                      className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-3 py-1.5"
                      data-testid="project-quick-select-bulk-bar"
                    >
                      <span className="text-xs tabular-nums text-[var(--text-secondary)]">
                        已选 {selectedProjects.length}
                      </span>
                      <span className="flex items-center gap-1">
                        <button
                          type="button"
                          className={`${textControlClass} px-1.5`}
                          disabled={bulkDeleting || matches.length === 0}
                          onClick={() =>
                            setSelectedIds((current) => {
                              const next = new Set(current);
                              for (const project of matches) {
                                if (allMatchesSelected) next.delete(project.id);
                                else next.add(project.id);
                              }
                              return next;
                            })
                          }
                          data-testid="project-quick-select-all"
                        >
                          {allMatchesSelected ? '取消全选' : '全选'}
                        </button>
                        <button
                          type="button"
                          className="flex h-7 items-center gap-1 rounded px-1.5 text-[11px] text-[var(--status-error)] hover:bg-[var(--bg-tertiary)] disabled:cursor-not-allowed disabled:opacity-35"
                          disabled={selectedProjects.length === 0 || bulkDeleting}
                          onClick={() => void deleteSelected()}
                          data-testid="project-quick-select-delete"
                        >
                          {bulkDeleting ? (
                            <TbLoader2
                              size={13}
                              className="motion-safe:animate-spin motion-reduce:animate-none"
                              aria-hidden="true"
                            />
                          ) : (
                            <TbTrash size={13} aria-hidden="true" />
                          )}
                          删除
                        </button>
                        <button
                          type="button"
                          className={`${textControlClass} px-1.5`}
                          disabled={bulkDeleting}
                          onClick={exitSelecting}
                          data-testid="project-quick-select-done"
                        >
                          完成
                        </button>
                      </span>
                    </div>
                  ) : null}
                  <div className="grid min-h-0 grid-cols-3 auto-rows-max content-start items-start gap-3 overflow-y-auto p-3">
                    {matches.map((project) => (
                      <ProjectChoiceCard
                        key={project.id}
                        project={project}
                        dateMode={sortMode === 'created' ? 'created' : 'updated'}
                        active={project.path === activeProjectPath}
                        deleting={deletingIds.has(project.id) || bulkDeleting}
                        selecting={selecting}
                        selected={selectedIds.has(project.id)}
                        onToggle={() => toggleSelected(project.id)}
                        onRename={(name) => onRename(project.id, name)}
                        onDelete={() => void onDelete(project.id, project.path)}
                        onSelect={() => {
                          onSelect(project.path);
                          closePanel(true);
                        }}
                      />
                    ))}
                    {matches.length === 0 ? (
                      <p className="col-span-3 py-4 text-center text-xs text-[var(--text-tertiary)]">
                        {projects.length ? '没有匹配的项目' : '暂无项目'}
                      </p>
                    ) : null}
                  </div>
                </>
              )}
            </div>,
            document.body
          )
        : null}
    </div>
  );
}
