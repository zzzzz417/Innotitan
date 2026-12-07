import type {
  DockviewApi,
  DockviewGroupPanel,
  DockviewPanelApi,
  SerializedDockview,
} from 'dockview';

// Give the collapsed rail enough room for a clear icon and label.
export const COLLAPSED_PANEL_SIZE = 44;
type Axis = 'width' | 'height';
type GridNode = SerializedDockview['grid']['root'];

// Only resize the group's immediate split. Setting both dimensions also shrinks
// ancestor splits in nested layouts, leaving an unusable strip in the workspace.
function findSplitAxis(node: GridNode, groupId: string, axis: Axis): Axis | null {
  if (!Array.isArray(node.data)) return null;
  for (const child of node.data) {
    if (!Array.isArray(child.data) && child.data.id === groupId) return axis;
    const nested = findSplitAxis(child, groupId, axis === 'width' ? 'height' : 'width');
    if (nested) return nested;
  }
  return null;
}

function primaryGroups(api: DockviewApi) {
  return [
    ...new Set(
      api.panels
        .filter((panel) => panel.api.component === 'preview' || panel.api.component === 'ai-chat')
        .map((panel) => panel.group)
    ),
  ];
}

export function createWorkspacePanelCollapse(api: DockviewApi) {
  let version = 0;
  const listeners = new Set<() => void>();
  let subscriptions: { dispose(): void }[] = [];
  let collapsed: {
    group: DockviewGroupPanel;
    axis: Axis;
    size: number;
    headerHidden: boolean;
    constraints: Map<DockviewGroupPanel, { minimum: number; maximum: number }>;
  } | null = null;

  const notify = () => {
    version += 1;
    listeners.forEach((listener) => listener());
  };

  const expand = () => {
    if (!collapsed) return;
    const previous = collapsed;
    collapsed = null;
    for (const [group, constraints] of previous.constraints) {
      if (!api.groups.includes(group)) continue;
      group.api.setConstraints(
        previous.axis === 'width'
          ? { minimumWidth: constraints.minimum, maximumWidth: constraints.maximum }
          : { minimumHeight: constraints.minimum, maximumHeight: constraints.maximum }
      );
    }
    if (api.groups.includes(previous.group)) {
      previous.group.header.hidden = previous.headerHidden;
      previous.group.api.setSize({ [previous.axis]: previous.size });
    }
    notify();
  };

  const getAxis = (panel: DockviewPanelApi) => {
    if (panel.location.type !== 'grid' || panel.isMaximized()) return null;
    const { grid } = api.toJSON();
    return findSplitAxis(
      grid.root,
      panel.group.id,
      grid.orientation === 'HORIZONTAL' ? 'width' : 'height'
    );
  };

  const canCollapse = (panel: DockviewPanelApi) =>
    !collapsed &&
    getAxis(panel) !== null &&
    primaryGroups(api).some((group) => group !== panel.group && group.api.isVisible);

  return {
    getSnapshot: () => version,
    isCollapsed: (panel: DockviewPanelApi) => collapsed?.group === panel.group,
    getAxis: (panel: DockviewPanelApi) =>
      collapsed?.group === panel.group ? collapsed.axis : getAxis(panel),
    canCollapse,
    toggle: (panel: DockviewPanelApi) => {
      if (collapsed?.group === panel.group) {
        expand();
        return;
      }
      if (!canCollapse(panel)) return;
      const axis = getAxis(panel)!;
      const group = panel.group;
      const groups = primaryGroups(api);
      const constraints = new Map(
        groups.map((item) => [
          item,
          {
            minimum: axis === 'width' ? item.minimumWidth : item.minimumHeight,
            maximum: axis === 'width' ? item.maximumWidth : item.maximumHeight,
          },
        ])
      );
      collapsed = {
        group,
        axis,
        size: group[axis],
        headerHidden: group.header.hidden,
        constraints,
      };
      // AI-first normally caps the chat width. Allow the remaining surface to
      // occupy the freed space, then restore its original limits on expansion.
      for (const item of groups) {
        item.api.setConstraints(
          axis === 'width'
            ? {
                minimumWidth: item === group ? COLLAPSED_PANEL_SIZE : item.minimumWidth,
                maximumWidth: item === group ? COLLAPSED_PANEL_SIZE : Number.MAX_SAFE_INTEGER,
              }
            : {
                minimumHeight: item === group ? COLLAPSED_PANEL_SIZE : item.minimumHeight,
                maximumHeight: item === group ? COLLAPSED_PANEL_SIZE : Number.MAX_SAFE_INTEGER,
              }
        );
      }
      group.header.hidden = true;
      group.api.setSize({ [axis]: COLLAPSED_PANEL_SIZE });
      notify();
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      if (listeners.size === 1) {
        subscriptions = [
          api.onDidLayoutChange(() => {
            if (
              collapsed &&
              (!api.groups.includes(collapsed.group) || primaryGroups(api).length < 2)
            ) {
              expand();
            }
            notify();
          }),
          api.onDidRemovePanel(expand),
          api.onDidMovePanel(expand),
          api.onWillDragGroup(expand),
          api.onWillDragPanel(expand),
          api.onDidActivePanelChange((panel) => {
            if (panel?.group === collapsed?.group) expand();
          }),
        ];
      }
      return () => {
        listeners.delete(listener);
        if (!listeners.size) {
          subscriptions.forEach((subscription) => subscription.dispose());
          subscriptions = [];
        }
      };
    },
  };
}

const controllers = new WeakMap<DockviewApi, ReturnType<typeof createWorkspacePanelCollapse>>();

export function getWorkspacePanelCollapse(api: DockviewApi) {
  let controller = controllers.get(api);
  if (!controller) {
    controller = createWorkspacePanelCollapse(api);
    controllers.set(api, controller);
  }
  return controller;
}
