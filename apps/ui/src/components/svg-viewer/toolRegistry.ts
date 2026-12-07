import type { ComponentType } from 'react';
import { AnnotateIcon, DistanceMeasureIcon, OrbitSelectIcon } from '../icons/PreviewToolIcons';
import type { ViewMode } from './types';

export const SVG_2D_TOOLS: {
  id: ViewMode;
  labelKey: 'previewTools.pan' | 'previewTools.measure' | 'previewTools.annotate';
  icon: ComponentType<{ size?: number }>;
  shortcut: string;
  /** Visual grouping in the floating palette; a divider separates groups. */
  group: 'select' | 'inspect';
}[] = [
  {
    id: 'pan',
    labelKey: 'previewTools.pan',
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
  },
];
