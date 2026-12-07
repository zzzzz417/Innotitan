import { useCallback, useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { IDockviewPanelProps } from 'dockview';
import { TbChevronDown, TbChevronLeft, TbChevronRight, TbChevronUp } from 'react-icons/tb';
import { Button, IconButton } from '../ui';
import { getWorkspacePanelCollapse } from '../../stores/workspacePanelCollapse';
import { getPlatform } from '../../platform';

const NOOP_SUBSCRIBE = () => () => {};
const STATIC_SNAPSHOT = 0;

type WorkspacePanelChildren = (collapseControl: ReactNode) => ReactNode;

export function CollapsibleWorkspacePanel(
  props: IDockviewPanelProps & { label: string; children: WorkspacePanelChildren }
) {
  if (!getPlatform().capabilities.hasFileSystem && props.api && props.containerApi) {
    return <WebWorkspacePanel {...props} />;
  }
  return <NativeCollapsibleWorkspacePanel {...props} />;
}

function WebWorkspacePanel({
  api,
  children,
}: IDockviewPanelProps & { children: WorkspacePanelChildren }) {
  useEffect(() => {
    // Hiding the AI panel must preserve the composer draft and transcript scroll.
    api.setRenderer('always');
  }, [api]);
  return (
    <div
      className="relative h-full w-full min-h-0 overflow-hidden"
      data-testid={`workspace-${api.component}-panel`}
    >
      {children(null)}
    </div>
  );
}

function NativeCollapsibleWorkspacePanel({
  api,
  containerApi,
  label,
  children,
}: IDockviewPanelProps & { label: string; children: WorkspacePanelChildren }) {
  const controller = api && containerApi ? getWorkspacePanelCollapse(containerApi) : null;
  useSyncExternalStore(
    controller?.subscribe ?? NOOP_SUBSCRIBE,
    controller?.getSnapshot ?? (() => STATIC_SNAPSHOT),
    controller?.getSnapshot ?? (() => STATIC_SNAPSHOT)
  );
  const [toolbarControlMounted, setToolbarControlMounted] = useState(false);
  const registerToolbarControl = useCallback((node: HTMLButtonElement | null) => {
    setToolbarControlMounted(Boolean(node));
  }, []);
  const collapsed = controller && api ? controller.isCollapsed(api) : false;
  const axis = controller && api ? controller.getAxis(api) : null;
  const canCollapse = controller && api ? controller.canCollapse(api) : false;
  if (!controller || !api) {
    return <>{children(null)}</>;
  }
  const isPreview = api.component === 'preview';
  const horizontal = axis !== 'height';
  const Chevron = horizontal
    ? collapsed !== isPreview
      ? TbChevronRight
      : TbChevronLeft
    : collapsed
      ? TbChevronDown
      : TbChevronUp;
  const actionLabel = `${collapsed ? '展开' : '折叠'}${label}`;
  const createCollapseControl = (markToolbarMounted = false) => (
    <IconButton
      ref={markToolbarMounted ? registerToolbarControl : undefined}
      size="md"
      variant="toolbar"
      className="shrink-0"
      tooltipSide="bottom"
      title={actionLabel}
      aria-label={actionLabel}
      aria-expanded={!collapsed}
      data-testid={`workspace-${api.component}-collapse-control`}
      onClick={() => controller.toggle(api)}
    >
      <Chevron size={16} />
    </IconButton>
  );
  const collapseControl = canCollapse ? createCollapseControl(true) : null;

  return (
    <div
      className="relative h-full w-full min-h-0 overflow-hidden"
      data-testid={`workspace-${api.component}-panel`}
      data-collapsed={collapsed}
    >
      {/* Keep both surfaces mounted: collapsing must preserve unsaved workbench
          drafts, camera position, conversation scroll and composer state. */}
      <div className="h-full w-full" hidden={collapsed}>
        {children(collapseControl)}
      </div>
      {/* Loading/error views may not have a toolbar. Keep the panel action
          available there; a mounted toolbar always owns its placement. */}
      {!collapsed && canCollapse && !toolbarControlMounted ? (
        <div
          className={`absolute z-40 flex h-10 items-center gap-2 ${horizontal && isPreview ? 'left-3' : 'right-3'}`}
          style={{ top: 'calc(var(--app-header-h) + 12px)' }}
          data-testid="workspace-fallback-actions"
        >
          {createCollapseControl()}
        </div>
      ) : null}
      {collapsed ? (
        <div
          className={`h-full w-full border-[var(--border-subtle)] bg-[var(--bg-secondary)] ${horizontal ? 'flex flex-col border-r' : 'flex flex-row border-b'}`}
          data-testid={`workspace-${api.component}-collapsed-rail`}
        >
          <Button
            variant="ghost"
            size="md"
            type="button"
            className={`group flex h-full w-full items-center justify-center gap-2 px-1.5 py-2 text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-tertiary)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)] focus-visible:ring-inset ${horizontal ? 'flex-col' : 'flex-row'}`}
            title={actionLabel}
            aria-label={actionLabel}
            aria-expanded={false}
            onClick={() => controller.toggle(api)}
          >
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-primary)] shadow-sm transition-colors group-hover:border-[var(--border-secondary)]">
              <Chevron size={16} />
            </span>
            <span
              className="text-[11px] font-medium leading-tight"
              style={horizontal ? { writingMode: 'vertical-rl' } : undefined}
            >
              {label}
            </span>
          </Button>
        </div>
      ) : null}
    </div>
  );
}
