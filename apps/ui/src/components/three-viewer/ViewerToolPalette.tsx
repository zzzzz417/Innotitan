import { Fragment } from 'react';
import { VIEWER_TOOLS } from './viewerToolRegistry';
import type { InteractionMode, LoadedPreviewModel } from './types';
import { IconButton } from '../ui';
import { ReferenceAxesIcon } from '../icons/PreviewToolIcons';
import { useI18n } from '../../i18n';

interface ViewerToolPaletteProps {
  mode: InteractionMode;
  onModeChange: (mode: InteractionMode) => void;
  loadedModel: LoadedPreviewModel | null;
  /** Whether the reference axes with their tick numbers are shown. */
  referenceVisible: boolean;
  onToggleReference: () => void;
}

function PaletteDivider() {
  return (
    <div
      aria-hidden="true"
      style={{
        height: '1px',
        alignSelf: 'stretch',
        margin: '3px 4px',
        backgroundColor: 'var(--border-subtle)',
      }}
    />
  );
}

export function ViewerToolPalette({
  mode,
  onModeChange,
  loadedModel,
  referenceVisible,
  onToggleReference,
}: ViewerToolPaletteProps) {
  const { t } = useI18n();
  const referenceLabel = t(
    referenceVisible ? 'previewTools.hideReference' : 'previewTools.showReference'
  );

  return (
    <div
      className="glass-overlay absolute left-3 z-10 flex -translate-y-1/2 flex-col items-center"
      style={{
        top: 'calc(50% + var(--viewer-top-inset, 0px) / 2)',
        padding: '5px',
        gap: '2px',
        border: '1px solid var(--border-subtle)',
        borderRadius: 'var(--radius-lg)',
        boxShadow: '0 4px 16px rgba(0, 0, 0, 0.10), 0 1px 3px rgba(0, 0, 0, 0.06)',
      }}
      data-testid="preview-tool-palette"
      onClick={(event) => event.stopPropagation()}
      onPointerDown={(event) => event.stopPropagation()}
    >
      {VIEWER_TOOLS.map((tool, index) => {
        const isActive = mode === tool.id;
        const isDisabled = tool.id !== 'orbit' && !loadedModel;
        const Icon = tool.icon;
        const shortcutLabel = tool.shortcut ? ` (${tool.shortcut})` : '';
        const label = t(tool.labelKey);
        const startsNewGroup = index > 0 && VIEWER_TOOLS[index - 1].group !== tool.group;

        return (
          <Fragment key={tool.id}>
            {startsNewGroup && <PaletteDivider />}
            <IconButton
              title={`${label}${shortcutLabel}`}
              tooltipSide="right"
              aria-label={`${label}${shortcutLabel}`}
              disabled={isDisabled}
              isActive={isActive}
              onClick={() => onModeChange(tool.id)}
              data-testid={`preview-toggle-${
                tool.id === 'orbit'
                  ? 'orbit'
                  : tool.id === 'measure-distance'
                    ? 'measure'
                    : tool.id === 'measure-bbox'
                      ? 'bbox'
                      : tool.id === 'section-plane'
                        ? 'section'
                        : 'annotate'
              }`}
            >
              <Icon size={17} />
            </IconButton>
          </Fragment>
        );
      })}
      <PaletteDivider />
      <IconButton
        title={referenceLabel}
        tooltipSide="right"
        aria-label={referenceLabel}
        onClick={onToggleReference}
        data-testid="preview-toggle-reference"
      >
        <ReferenceAxesIcon size={17} hidden={!referenceVisible} />
      </IconButton>
    </div>
  );
}
