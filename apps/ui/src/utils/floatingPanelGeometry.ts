export interface FloatingPanelRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface FloatingPanelBounds {
  width: number;
  height: number;
}

export interface FloatingPanelResizeEdges {
  top?: boolean;
  right?: boolean;
  bottom?: boolean;
  left?: boolean;
}

export interface FloatingPanelConstraints {
  inset: number;
  minWidth: number;
  minHeight: number;
  /** Extra top clearance (e.g. a frosted app header the workspace extends under). */
  topInset?: number;
}

export const DEFAULT_FLOATING_PANEL_CONSTRAINTS: FloatingPanelConstraints = {
  inset: 16,
  minWidth: 280,
  minHeight: 320,
};

function minTop(constraints: FloatingPanelConstraints): number {
  return constraints.inset + (constraints.topInset ?? 0);
}

const DEFAULT_WIDTH = 300;
const DEFAULT_BOTTOM_GAP = 64;

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function getConstrainedSizes(bounds: FloatingPanelBounds, constraints: FloatingPanelConstraints) {
  const availableWidth = Math.max(0, bounds.width - constraints.inset * 2);
  const availableHeight = Math.max(0, bounds.height - minTop(constraints) - constraints.inset);

  return {
    availableWidth,
    availableHeight,
    minWidth: Math.min(constraints.minWidth, availableWidth),
    minHeight: Math.min(constraints.minHeight, availableHeight),
  };
}

export function createDefaultFloatingPanelRect(
  bounds: FloatingPanelBounds,
  constraints = DEFAULT_FLOATING_PANEL_CONSTRAINTS
): FloatingPanelRect {
  const { availableWidth, availableHeight, minWidth, minHeight } = getConstrainedSizes(
    bounds,
    constraints
  );
  const width = clamp(DEFAULT_WIDTH, minWidth, availableWidth);
  const preferredHeight = bounds.height - minTop(constraints) - DEFAULT_BOTTOM_GAP;
  const height = clamp(preferredHeight, minHeight, availableHeight);

  return {
    x: Math.max(constraints.inset, bounds.width - constraints.inset - width),
    y: minTop(constraints),
    width,
    height,
  };
}

export function clampFloatingPanelRect(
  rect: FloatingPanelRect,
  bounds: FloatingPanelBounds,
  constraints = DEFAULT_FLOATING_PANEL_CONSTRAINTS
): FloatingPanelRect {
  const { availableWidth, availableHeight, minWidth, minHeight } = getConstrainedSizes(
    bounds,
    constraints
  );
  const width = clamp(rect.width, minWidth, availableWidth);
  const height = clamp(rect.height, minHeight, availableHeight);
  const maxX = Math.max(constraints.inset, bounds.width - constraints.inset - width);
  const maxY = Math.max(minTop(constraints), bounds.height - constraints.inset - height);

  return {
    x: clamp(rect.x, constraints.inset, maxX),
    y: clamp(rect.y, minTop(constraints), maxY),
    width,
    height,
  };
}

export function moveFloatingPanelRect(
  rect: FloatingPanelRect,
  deltaX: number,
  deltaY: number,
  bounds: FloatingPanelBounds,
  constraints = DEFAULT_FLOATING_PANEL_CONSTRAINTS
): FloatingPanelRect {
  return clampFloatingPanelRect(
    {
      ...rect,
      x: rect.x + deltaX,
      y: rect.y + deltaY,
    },
    bounds,
    constraints
  );
}

export function resizeFloatingPanelRect(
  rect: FloatingPanelRect,
  deltaX: number,
  deltaY: number,
  edges: FloatingPanelResizeEdges,
  bounds: FloatingPanelBounds,
  constraints = DEFAULT_FLOATING_PANEL_CONSTRAINTS
): FloatingPanelRect {
  const constrainedRect = clampFloatingPanelRect(rect, bounds, constraints);
  const { minWidth, minHeight } = getConstrainedSizes(bounds, constraints);
  let left = constrainedRect.x;
  let right = constrainedRect.x + constrainedRect.width;
  let top = constrainedRect.y;
  let bottom = constrainedRect.y + constrainedRect.height;

  if (edges.left) {
    left = clamp(constrainedRect.x + deltaX, constraints.inset, right - minWidth);
  } else if (edges.right) {
    right = clamp(
      constrainedRect.x + constrainedRect.width + deltaX,
      left + minWidth,
      bounds.width - constraints.inset
    );
  }

  if (edges.top) {
    top = clamp(constrainedRect.y + deltaY, minTop(constraints), bottom - minHeight);
  } else if (edges.bottom) {
    bottom = clamp(
      constrainedRect.y + constrainedRect.height + deltaY,
      top + minHeight,
      bounds.height - constraints.inset
    );
  }

  return clampFloatingPanelRect(
    {
      x: left,
      y: top,
      width: right - left,
      height: bottom - top,
    },
    bounds,
    constraints
  );
}
