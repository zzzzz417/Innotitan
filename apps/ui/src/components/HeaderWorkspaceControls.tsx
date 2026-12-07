import type { ReactNode } from 'react';
import {
  TbAdjustmentsHorizontal,
  TbArrowsHorizontal,
  TbEye,
  TbPencil,
  TbSparkles,
} from 'react-icons/tb';
import { t } from '../i18n';
import type { WorkspacePreset } from '../stores/layoutStore';
import { SegmentedControl } from './ui';

type HeaderLayoutPreset = WorkspacePreset;

function getLayoutOptions() {
  return [
    {
      value: 'default' as const,
      label: t('workspaceControls.edit'),
      icon: <TbPencil size={13} aria-hidden="true" />,
      title: t('workspaceControls.editTitle'),
    },
    {
      value: 'ai-first' as const,
      label: 'AI',
      icon: <TbSparkles size={13} aria-hidden="true" />,
      title: t('workspaceControls.aiTitle'),
    },
    {
      value: 'customizer-first' as const,
      label: t('workspaceControls.params'),
      icon: <TbAdjustmentsHorizontal size={13} aria-hidden="true" />,
      title: t('workspaceControls.paramsTitle'),
    },
    {
      value: 'wide-editor' as const,
      label: t('workspaceControls.wideEditor'),
      icon: <TbArrowsHorizontal size={13} aria-hidden="true" />,
      title: t('workspaceControls.wideEditorTitle'),
    },
    {
      value: 'wide-preview' as const,
      label: t('workspaceControls.widePreview'),
      icon: <TbEye size={13} aria-hidden="true" />,
      title: t('workspaceControls.widePreviewTitle'),
    },
    {
      value: 'minimal' as const,
      label: t('workspaceControls.minimal'),
      icon: <TbPencil size={13} aria-hidden="true" />,
      title: t('workspaceControls.minimalTitle'),
    },
  ] satisfies Array<{
    value: HeaderLayoutPreset;
    label: string;
    icon: ReactNode;
    title: string;
  }>;
}

interface HeaderWorkspaceControlsProps {
  layoutPreset: HeaderLayoutPreset;
  onLayoutPresetChange: (preset: HeaderLayoutPreset) => void;
}

export function HeaderWorkspaceControls({
  layoutPreset,
  onLayoutPresetChange,
}: HeaderWorkspaceControlsProps) {
  const layoutOptions = getLayoutOptions();

  return (
    <div className="shrink-0">
      <SegmentedControl
        size="sm"
        density="compact"
        aria-label={t('workspaceControls.layoutAria')}
        options={layoutOptions}
        value={layoutPreset}
        onChange={onLayoutPresetChange}
      />
    </div>
  );
}

export type { HeaderLayoutPreset };
