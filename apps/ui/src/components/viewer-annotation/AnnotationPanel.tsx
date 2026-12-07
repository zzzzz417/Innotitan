import {
  TbArrowBackUp,
  TbBrush,
  TbCircle,
  TbLink,
  TbSettings,
  TbSquare,
  TbTrash,
  TbX,
} from 'react-icons/tb';
import { Button, IconButton } from '../ui';
import type { AnnotationTool } from './types';
import { useI18n } from '../../i18n';

interface AnnotationPanelProps {
  tool: AnnotationTool;
  onToolChange: (tool: AnnotationTool) => void;
  onUndo: () => void;
  onClear: () => void;
  onCancel: () => void;
  onAttach: () => void | Promise<void>;
  canUndo: boolean;
  canClear: boolean;
  canAttach: boolean;
  attachState?: 'ready' | 'attaching' | 'add-api-key';
}

const TOOLS: Array<{
  id: AnnotationTool;
  labelKey:
    | 'previewTools.annotation.box'
    | 'previewTools.annotation.oval'
    | 'previewTools.annotation.freehand';
  icon: typeof TbSquare;
}> = [
  { id: 'box', labelKey: 'previewTools.annotation.box', icon: TbSquare },
  { id: 'oval', labelKey: 'previewTools.annotation.oval', icon: TbCircle },
  { id: 'freehand', labelKey: 'previewTools.annotation.freehand', icon: TbBrush },
];

function ToolbarDivider() {
  return (
    <div
      aria-hidden="true"
      className="h-6 w-px shrink-0"
      style={{ backgroundColor: 'var(--border-primary)' }}
    />
  );
}

export function AnnotationPanel({
  tool,
  onToolChange,
  onUndo,
  onClear,
  onCancel,
  onAttach,
  canUndo,
  canClear,
  canAttach,
  attachState = 'ready',
}: AnnotationPanelProps) {
  const { t } = useI18n();
  const attachLabel =
    attachState === 'add-api-key'
      ? t('previewTools.annotation.addApiKey')
      : attachState === 'attaching'
        ? t('previewTools.annotation.attaching')
        : t('previewTools.annotation.attach');
  const AttachIcon = attachState === 'add-api-key' ? TbSettings : TbLink;

  return (
    <div
      className="absolute bottom-3 left-1/2 z-40 -translate-x-1/2"
      data-testid="viewer-annotation-panel"
    >
      <div
        className="flex items-center gap-2 rounded-xl px-3 py-2 shadow-lg"
        style={{
          backgroundColor: 'color-mix(in srgb, var(--bg-elevated) 94%, transparent)',
          border: '1px solid var(--border-primary)',
          backdropFilter: 'blur(12px)',
        }}
      >
        {TOOLS.map((entry) => {
          const Icon = entry.icon;
          const active = tool === entry.id;
          const label = t(entry.labelKey);
          return (
            <IconButton
              key={entry.id}
              variant="toolbar"
              size="md"
              isActive={active}
              onClick={() => onToolChange(entry.id)}
              title={label}
              tooltipSide="top"
              aria-label={label}
              data-testid={`viewer-annotation-tool-${entry.id}`}
            >
              <Icon size={16} />
            </IconButton>
          );
        })}

        <ToolbarDivider />

        <IconButton
          variant="toolbar"
          size="md"
          onClick={onUndo}
          disabled={!canUndo}
          title={t('previewTools.annotation.undo')}
          tooltipSide="top"
          aria-label={t('previewTools.annotation.undo')}
          data-testid="viewer-annotation-undo"
        >
          <TbArrowBackUp size={16} />
        </IconButton>

        <IconButton
          variant="toolbar"
          size="md"
          onClick={onClear}
          disabled={!canClear}
          title={t('previewTools.annotation.clear')}
          tooltipSide="top"
          aria-label={t('previewTools.annotation.clearAria')}
          data-testid="viewer-annotation-clear"
        >
          <TbTrash size={16} />
        </IconButton>

        <ToolbarDivider />

        <Button
          type="button"
          variant="primary"
          size="sm"
          onClick={() => {
            void onAttach();
          }}
          disabled={!canAttach}
          data-testid="viewer-annotation-attach"
          className="gap-2 whitespace-nowrap px-3"
        >
          <AttachIcon size={16} />
          <span>{attachLabel}</span>
        </Button>

        <IconButton
          variant="toolbar"
          size="md"
          onClick={onCancel}
          title={t('previewTools.annotation.cancel')}
          tooltipSide="top"
          aria-label={t('previewTools.annotation.cancelAria')}
          data-testid="viewer-annotation-cancel"
        >
          <TbX size={16} />
        </IconButton>
      </div>
    </div>
  );
}
