import { useMemo, useState } from 'react';
import {
  TbBox,
  TbChevronDown,
  TbChevronRight,
  TbCircle,
  TbCube,
  TbEye,
  TbEyeClosed,
  TbGitMerge,
  TbLayersIntersect,
  TbLock,
  TbLockOpen,
  TbRepeat,
} from 'react-icons/tb';
import { Button, IconButton, Text } from '../ui';
import { workbenchSceneObjects, type WorkbenchComponent } from '../../services/componentWorkbench';

// eslint-disable-next-line react-refresh/only-export-components
export const OBJECT_TYPE_LABELS = {
  primitive: '几何体',
  instance: '组件实例',
  boolean: '布尔对象',
  group: '分组',
  generator: '生成器',
} as const;

interface Props {
  components: WorkbenchComponent[];
  selectedId: string | null;
  selectedIds?: ReadonlySet<string>;
  hiddenIds: Set<string>;
  lockedIds: Set<string>;
  loading: boolean;
  error?: string;
  onSelect: (id: string, additive?: boolean) => void;
  onToggleVisibility: (id: string) => void;
  onToggleLock: (id: string) => void;
}

const ROOT_PARENT = '__workbench_root__';
const collapseKeyFor = (component: WorkbenchComponent) => `${component.id}:${component.name}`;

function restrictedByAncestor(
  component: WorkbenchComponent,
  ids: ReadonlySet<string>,
  byId: ReadonlyMap<string, WorkbenchComponent>
) {
  let current: WorkbenchComponent | undefined = component;
  while (current) {
    if (ids.has(current.id)) return true;
    current = current.parentId ? byId.get(current.parentId) : undefined;
  }
  return false;
}

export function WorkbenchObjectTree({
  components,
  selectedId,
  selectedIds,
  hiddenIds,
  lockedIds,
  loading,
  error,
  onSelect,
  onToggleVisibility,
  onToggleLock,
}: Props) {
  const [collapsed, setCollapsed] = useState(new Set<string>());
  const componentById = useMemo(
    () => new Map(components.map((component) => [component.id, component] as const)),
    [components]
  );
  const childrenByParent = useMemo(() => {
    const map = new Map<string, WorkbenchComponent[]>();
    for (const component of components) {
      const key = component.parentId ?? ROOT_PARENT;
      const children = map.get(key);
      if (children) children.push(component);
      else map.set(key, [component]);
    }
    return map;
  }, [components]);
  const shown = useMemo(
    () =>
      components.filter((component) => {
        let parentId = component.parentId;
        while (parentId) {
          const parent = componentById.get(parentId);
          if (!parent) break;
          if (collapsed.has(collapseKeyFor(parent))) return false;
          parentId = parent.parentId;
        }
        return true;
      }),
    [collapsed, componentById, components]
  );
  const disabledIds = useMemo(
    () =>
      new Set(
        components.filter((component) => component.disabled).map((component) => component.id)
      ),
    [components]
  );
  const resultOwnerById = useMemo(() => {
    const map = new Map<string, WorkbenchComponent>();
    for (const component of components) {
      let parent = component.parentId ? componentById.get(component.parentId) : undefined;
      while (parent) {
        if (
          parent.type === 'boolean' ||
          parent.kind === 'hull' ||
          parent.kind === 'minkowski' ||
          parent.kind === 'linear_extrude' ||
          parent.kind === 'rotate_extrude' ||
          parent.kind === 'offset' ||
          parent.kind === 'projection' ||
          parent.kind === 'render' ||
          parent.kind === 'intersection_for'
        ) {
          map.set(component.id, parent);
          break;
        }
        parent = parent.parentId ? componentById.get(parent.parentId) : undefined;
      }
    }
    return map;
  }, [componentById, components]);
  const sceneObjectCount = useMemo(() => workbenchSceneObjects(components).length, [components]);
  const toggleCollapsed = (component: WorkbenchComponent) => {
    const key = collapseKeyFor(component);
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  return (
    <>
      <div
        className="flex items-center justify-between border-b px-3 py-2 text-[11px]"
        style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-tertiary)' }}
      >
        <span>场景 · {sceneObjectCount} 个组件</span>
        <span>显示 / 锁定</span>
      </div>
      <div
        className="min-h-0 flex-1 overflow-x-auto overflow-y-auto py-1"
        role="tree"
        aria-label="场景对象"
        aria-multiselectable="true"
        aria-busy={loading}
      >
        {loading || !components.length ? (
          <div
            className="px-3 py-6 text-xs"
            role="status"
            style={{ color: 'var(--text-tertiary)' }}
          >
            {loading
              ? '正在读取对象层级…'
              : (error ?? '暂无对象。添加几何体或调用组件模块后可在此编辑。')}
          </div>
        ) : (
          shown.map((component, index) => {
            const children = childrenByParent.get(component.id) ?? [];
            const siblings = childrenByParent.get(component.parentId ?? ROOT_PARENT) ?? [];
            const expanded = children.length
              ? !collapsed.has(collapseKeyFor(component))
              : undefined;
            const active = selectedIds
              ? selectedIds.has(component.id)
              : component.id === selectedId;
            const sourceDisabled = restrictedByAncestor(component, disabledIds, componentById);
            const hidden =
              sourceDisabled || restrictedByAncestor(component, hiddenIds, componentById);
            const locked = restrictedByAncestor(component, lockedIds, componentById);
            const parentHidden = sourceDisabled || (!hiddenIds.has(component.id) && hidden);
            const parentLocked = !lockedIds.has(component.id) && locked;
            const resultOwner = resultOwnerById.get(component.id);
            const Icon =
              component.type === 'boolean'
                ? TbGitMerge
                : component.type === 'group'
                  ? TbLayersIntersect
                  : component.type === 'generator'
                    ? TbRepeat
                    : component.kind === 'sphere'
                      ? TbCircle
                      : component.kind === 'cube'
                        ? TbCube
                        : TbBox;
            return (
              <div
                key={component.id}
                role="treeitem"
                aria-label={component.name}
                aria-level={component.depth + 1}
                aria-selected={active}
                aria-expanded={expanded}
                aria-posinset={siblings.findIndex((sibling) => sibling.id === component.id) + 1}
                aria-setsize={siblings.length}
                className="flex min-w-max items-center pr-1"
                style={{
                  paddingLeft: 4 + component.depth * 14,
                  minWidth: `${Math.max(264, 264 + component.depth * 14)}px`,
                  background: active
                    ? 'color-mix(in srgb, var(--accent-primary) 14%, transparent)'
                    : undefined,
                }}
              >
                {children.length ? (
                  <IconButton
                    size="sm"
                    aria-label={`${expanded ? '折叠' : '展开'} ${component.name}`}
                    onClick={() => toggleCollapsed(component)}
                  >
                    {expanded ? <TbChevronDown size={12} /> : <TbChevronRight size={12} />}
                  </IconButton>
                ) : (
                  <span className="w-7 shrink-0" />
                )}
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-auto min-h-10 min-w-0 flex-1 shrink-0 justify-start gap-2 rounded-none px-1 py-1.5 text-left"
                  aria-pressed={active}
                  tabIndex={active || (!selectedId && index === 0) ? 0 : -1}
                  data-testid={`workbench-component-${component.id}`}
                  data-object-select={component.id}
                  onClick={(event) =>
                    onSelect(component.id, event.shiftKey || event.ctrlKey || event.metaKey)
                  }
                  onKeyDown={(event) => {
                    let target: WorkbenchComponent | undefined;
                    if (event.key === 'ArrowDown')
                      target = shown[Math.min(index + 1, shown.length - 1)];
                    if (event.key === 'ArrowUp') target = shown[Math.max(index - 1, 0)];
                    if (event.key === 'Home') target = shown[0];
                    if (event.key === 'End') target = shown[shown.length - 1];
                    if (event.key === 'ArrowRight' && children.length) {
                      if (!expanded) toggleCollapsed(component);
                      else target = children[0];
                    }
                    if (event.key === 'ArrowLeft') {
                      if (expanded) toggleCollapsed(component);
                      else target = components.find((item) => item.id === component.parentId);
                    }
                    if (
                      ['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(
                        event.key
                      )
                    )
                      event.preventDefault();
                    if (target) {
                      onSelect(target.id);
                      const buttons = event.currentTarget
                        .closest('[role="tree"]')
                        ?.querySelectorAll<HTMLButtonElement>('[data-object-select]');
                      Array.from(buttons ?? [])
                        .find((button) => button.dataset.objectSelect === target.id)
                        ?.focus();
                    }
                  }}
                  style={{
                    color: active ? 'var(--text-primary)' : 'var(--text-secondary)',
                    opacity: hidden ? 0.5 : 1,
                  }}
                >
                  <Icon size={15} className="shrink-0" style={{ color: 'var(--accent-primary)' }} />
                  <span className="min-w-0 flex-1 overflow-hidden">
                    <span
                      className="block max-w-[190px] truncate whitespace-nowrap"
                      title={component.name}
                    >
                      {component.name}
                    </span>
                    <span className="block text-[10px]" style={{ color: 'var(--text-tertiary)' }}>
                      {OBJECT_TYPE_LABELS[component.type]}
                      {children.length
                        ? ` · ${children.length} 个子对象`
                        : component.empty
                          ? ' · 无实例'
                          : ''}
                    </span>
                    {component.unresolved ? (
                      <span
                        className="block text-[10px]"
                        style={{ color: 'var(--color-warning)' }}
                        title={component.unresolved}
                      >
                        未展开 · {component.unresolved}
                      </span>
                    ) : null}
                  </span>
                </Button>
                <IconButton
                  size="sm"
                  aria-label={`${hidden ? '显示' : '隐藏'} ${component.name}`}
                  aria-pressed={!hidden}
                  title={
                    resultOwner
                      ? `作为 ${resultOwner.name} 的输入，显示由结果对象控制`
                      : sourceDisabled
                        ? '已在模型中禁用'
                        : parentHidden
                          ? '父对象已隐藏，请先显示父对象'
                          : hidden
                            ? '在视口显示'
                            : '在视口隐藏'
                  }
                  disabled={parentHidden || Boolean(resultOwner)}
                  onClick={() => onToggleVisibility(component.id)}
                >
                  {hidden ? <TbEyeClosed size={14} /> : <TbEye size={14} />}
                </IconButton>
                <IconButton
                  size="sm"
                  aria-label={`${locked ? '解锁' : '锁定'} ${component.name}`}
                  aria-pressed={locked}
                  title={
                    parentLocked
                      ? '父对象已锁定，请先解锁父对象'
                      : locked
                        ? '允许编辑对象'
                        : '锁定对象编辑'
                  }
                  disabled={parentLocked}
                  onClick={() => onToggleLock(component.id)}
                >
                  {locked ? <TbLock size={13} /> : <TbLockOpen size={13} />}
                </IconButton>
              </div>
            );
          })
        )}
      </div>
      <div className="border-t px-3 py-2" style={{ borderColor: 'var(--border-subtle)' }}>
        <Text variant="caption" color="tertiary">
          {components.length} 个节点 · ↑↓ 选择 · ←→ 层级
        </Text>
      </div>
    </>
  );
}
