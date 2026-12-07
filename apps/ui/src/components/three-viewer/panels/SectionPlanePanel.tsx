import { Button, SegmentedControl, RangeSlider, Toggle } from '../../ui';
import { clampSectionOffset, getSectionAxisBounds } from '../sectionPlaneController';
import type { SectionAxis, ToolContextPanelProps } from '../types';
import { useI18n } from '../../../i18n';

const ROW = 'flex items-center justify-between gap-3';
const LABEL = 'text-xs shrink-0';

export function SectionPlanePanel({
  loadedModel,
  sectionState,
  onSectionStateChange,
  onSectionReset,
}: ToolContextPanelProps) {
  const { t } = useI18n();

  if (!loadedModel || !sectionState) {
    return null;
  }

  const axisBounds = getSectionAxisBounds(loadedModel.bounds, sectionState.axis);
  const axisOptions: { value: SectionAxis; label: string; title: string }[] = [
    { value: 'x', label: 'X', title: t('previewTools.section.axisX') },
    { value: 'y', label: 'Z', title: t('previewTools.section.axisY') },
    { value: 'z', label: 'Y', title: t('previewTools.section.axisZ') },
  ];

  return (
    <div className="flex flex-col gap-2.5" data-testid="preview-3d-section-controls">
      {/* Axis */}
      <div className={ROW}>
        <span className={LABEL} style={{ color: 'var(--text-tertiary)' }}>
          {t('previewTools.section.axis')}
        </span>
        <SegmentedControl
          options={axisOptions}
          value={sectionState.axis}
          size="sm"
          onChange={(axis) => {
            const bounds = getSectionAxisBounds(loadedModel.bounds, axis);
            onSectionStateChange({
              enabled: true,
              axis,
              inverted: false,
              offset: (bounds.min + bounds.max) / 2,
            });
          }}
          aria-label={t('previewTools.section.axisAria')}
        />
      </div>

      {/* Invert */}
      <div className={ROW}>
        <span className={LABEL} style={{ color: 'var(--text-tertiary)' }}>
          {t('previewTools.section.invert')}
        </span>
        <Toggle
          checked={sectionState.inverted}
          onChange={() =>
            onSectionStateChange({ ...sectionState, inverted: !sectionState.inverted })
          }
          aria-label={t('previewTools.section.invertAria')}
        />
      </div>

      {/* Offset */}
      <div className="flex flex-col gap-1.5">
        <span className={LABEL} style={{ color: 'var(--text-tertiary)' }}>
          {t('previewTools.section.offset')}
        </span>
        <RangeSlider
          min={axisBounds.min}
          max={axisBounds.max}
          step={Math.max(loadedModel.diagonal / 200, 0.01)}
          value={sectionState.offset}
          onChange={(value) =>
            onSectionStateChange({
              ...sectionState,
              offset: clampSectionOffset(loadedModel.bounds, sectionState.axis, value),
            })
          }
          aria-label={t('previewTools.section.offsetAria')}
          data-testid="preview-3d-section-slider"
        />
      </div>

      {/* Footer */}
      <div className={ROW}>
        <span className="text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
          {t('previewTools.section.keyboardHint')}
        </span>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={onSectionReset}
          data-testid="preview-3d-section-reset"
        >
          {t('previewTools.section.reset')}
        </Button>
      </div>
    </div>
  );
}
