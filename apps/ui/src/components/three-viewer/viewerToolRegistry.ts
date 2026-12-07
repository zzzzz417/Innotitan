import type React from 'react';
import {
  AnnotateIcon,
  BoundsMeasureIcon,
  DistanceMeasureIcon,
  OrbitSelectIcon,
  SectionPlaneIcon,
} from '../icons/PreviewToolIcons';
import type { InteractionMode, ToolContextPanelProps } from './types';
import { SectionPlanePanel } from './panels/SectionPlanePanel';
import { MeasurePanel } from './panels/MeasurePanel';
import { BBoxPanel } from './panels/BBoxPanel';

export interface ViewerToolDefinition {
  id: InteractionMode;
  labelKey:
    | 'previewTools.orbit'
    | 'previewTools.measure'
    | 'previewTools.bounds'
    | 'previewTools.section'
    | 'previewTools.annotate';
  icon: React.ComponentType<{ size?: number }>;
  shortcut: string | null;
  /** Visual grouping in the floating palette; a divider separates groups. */
  group: 'select' | 'inspect';
  contextPanel?: React.ComponentType<ToolContextPanelProps>;
}

export const VIEWER_TOOLS: ViewerToolDefinition[] = [
  {
    id: 'orbit',
    labelKey: 'previewTools.orbit',
    icon: OrbitSelectIcon,
    shortcut: 'Esc',
    group: 'select',
  },
  {
    id: 'annotate',
    labelKey: 'previewTools.annotate',
    icon: AnnotateIcon,
    shortcut: 'A',
    group: 'select',
  },
  {
    id: 'measure-distance',
    labelKey: 'previewTools.measure',
    icon: DistanceMeasureIcon,
    shortcut: 'M',
    group: 'inspect',
    contextPanel: MeasurePanel,
  },
  {
    id: 'measure-bbox',
    labelKey: 'previewTools.bounds',
    icon: BoundsMeasureIcon,
    shortcut: 'B',
    group: 'inspect',
    contextPanel: BBoxPanel,
  },
  {
    id: 'section-plane',
    labelKey: 'previewTools.section',
    icon: SectionPlaneIcon,
    shortcut: 'S',
    group: 'inspect',
    contextPanel: SectionPlanePanel,
  },
];
