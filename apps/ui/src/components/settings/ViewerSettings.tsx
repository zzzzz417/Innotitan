import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Button,
  RangeSlider,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Toggle,
} from '../ui';
import type { Settings } from '../../stores/settingsStore';
import { SettingsCard, SettingsCardHeader, SettingsControlRow } from './SettingsPrimitives';
import { t } from '../../i18n';
import {
  detectHardwareRenderingCapabilities,
  type HardwareRenderingCapabilities,
  type RenderBackendPreference,
} from '../../services/hardwareRendering';
import { clampWebRenderThreads, getMaxWebRenderThreads } from '../../services/webRenderThreads';

interface ViewerRow {
  key: keyof Settings['viewer'];
  id: string;
  testId?: string;
  label: string;
  description: string;
  disabled?: boolean;
}

function getViewer3DRows(): ViewerRow[] {
  return [
    {
      key: 'showAxes',
      id: 'viewer-show-axes',
      testId: 'settings-viewer-show-axes',
      label: t('viewer.showAxesLabel'),
      description: t('viewer.showAxesDescription'),
    },
    {
      key: 'showAxisLabels',
      id: 'viewer-show-axis-labels',
      testId: 'settings-viewer-show-axis-labels',
      label: t('viewer.showAxisLabelsLabel'),
      description: t('viewer.showAxisLabelsDescription'),
    },
    {
      key: 'show3DGrid',
      id: 'viewer-show-3d-grid',
      label: t('viewer.show3DGridLabel'),
      description: t('viewer.show3DGridDescription'),
    },
    {
      key: 'showShadows',
      id: 'viewer-show-shadows',
      label: t('viewer.showShadowsLabel'),
      description: t('viewer.showShadowsDescription'),
    },
    {
      key: 'showModelColors',
      id: 'viewer-show-model-colors',
      testId: 'settings-viewer-show-model-colors',
      label: t('viewer.showModelColorsLabel'),
      description: t('viewer.showModelColorsDescription'),
    },
    {
      key: 'showViewcube',
      id: 'viewer-show-viewcube',
      label: t('viewer.showViewcubeLabel'),
      description: t('viewer.showViewcubeDescription'),
    },
    {
      key: 'measurementSnapEnabled',
      id: 'viewer-measurement-snap-enabled',
      label: t('viewer.measurementSnapEnabledLabel'),
      description: t('viewer.measurementSnapEnabledDescription'),
    },
    {
      key: 'showSelectionInfo',
      id: 'viewer-show-selection-info',
      label: t('viewer.showSelectionInfoLabel'),
      description: t('viewer.showSelectionInfoDescription'),
    },
  ];
}

function getViewer2DRows(): ViewerRow[] {
  return [
    {
      key: 'show2DGrid',
      id: 'viewer-show-2d-grid',
      label: t('viewer.show2DGridLabel'),
      description: t('viewer.show2DGridDescription'),
    },
    {
      key: 'show2DAxes',
      id: 'viewer-show-2d-axes',
      label: t('viewer.show2DAxesLabel'),
      description: t('viewer.show2DAxesDescription'),
    },
    {
      key: 'show2DOrigin',
      id: 'viewer-show-2d-origin',
      label: t('viewer.show2DOriginLabel'),
      description: t('viewer.show2DOriginDescription'),
    },
    {
      key: 'show2DBounds',
      id: 'viewer-show-2d-bounds',
      label: t('viewer.show2DBoundsLabel'),
      description: t('viewer.show2DBoundsDescription'),
    },
    {
      key: 'show2DCursorCoords',
      id: 'viewer-show-2d-cursor-coords',
      label: t('viewer.show2DCursorCoordsLabel'),
      description: t('viewer.show2DCursorCoordsDescription'),
    },
    {
      key: 'enable2DGridSnap',
      id: 'viewer-enable-2d-grid-snap',
      label: t('viewer.enable2DGridSnapLabel'),
      description: t('viewer.enable2DGridSnapDescription'),
    },
  ];
}

interface ViewerSettingsProps {
  settings: Settings;
  onViewerChange: <K extends keyof Settings['viewer']>(
    key: K,
    value: Settings['viewer'][K]
  ) => void;
  /**
   * Set only after the loaded threaded WASM artifact has been validated.
   * Browser primitives alone are not sufficient to enable this control.
   */
  webRenderThreadsAvailable?: boolean;
}

function ViewerCard({
  title,
  description,
  rows,
  settings,
  onViewerChange,
}: {
  title: string;
  description: string;
  rows: ViewerRow[];
  settings: Settings;
  onViewerChange: ViewerSettingsProps['onViewerChange'];
}) {
  return (
    <SettingsCard>
      <SettingsCardHeader title={title} description={description} />
      {rows.map((row, index) => (
        <SettingsControlRow
          key={row.key}
          divided={index > 0}
          label={row.label}
          description={row.description}
          htmlFor={row.id}
          control={
            <Toggle
              id={row.id}
              data-testid={row.testId}
              checked={settings.viewer[row.key] as boolean}
              disabled={row.disabled}
              onChange={(v) => onViewerChange(row.key, v)}
            />
          }
        />
      ))}
    </SettingsCard>
  );
}

export function ViewerSettings({
  settings,
  onViewerChange,
  webRenderThreadsAvailable = false,
}: ViewerSettingsProps) {
  const resolved3DRows = getViewer3DRows().map((row) =>
    row.key === 'showAxisLabels' ? { ...row, disabled: !settings.viewer.showAxes } : row
  );
  const viewer2DRows = getViewer2DRows();
  const [capabilities, setCapabilities] = useState<HardwareRenderingCapabilities | null>(null);
  const [isCheckingCapabilities, setIsCheckingCapabilities] = useState(true);
  const probeGeneration = useRef(0);
  const isBrowser = typeof window !== 'undefined' && !('__TAURI_INTERNALS__' in window);

  const checkCapabilities = useCallback(async () => {
    const generation = ++probeGeneration.current;
    setIsCheckingCapabilities(true);
    try {
      const detected = await detectHardwareRenderingCapabilities();
      if (generation === probeGeneration.current) setCapabilities(detected);
    } catch {
      if (generation === probeGeneration.current) setCapabilities(null);
    } finally {
      if (generation === probeGeneration.current) setIsCheckingCapabilities(false);
    }
  }, []);

  useEffect(() => {
    if (isBrowser) void checkCapabilities();
    return () => {
      probeGeneration.current += 1;
    };
  }, [checkCapabilities, isBrowser]);

  const acceleration = capabilities?.hardwareAcceleration ?? 'unknown';
  const canSelectEngine = !isCheckingCapabilities && acceleration === 'available';
  const hardwareConcurrency =
    typeof navigator !== 'undefined' ? navigator.hardwareConcurrency : undefined;
  const maxWebRenderThreads = getMaxWebRenderThreads(hardwareConcurrency);
  const effectiveWebRenderThreads = clampWebRenderThreads(
    settings.viewer.renderThreads,
    hardwareConcurrency
  );
  const canSelectWebRenderThreads = isBrowser && webRenderThreadsAvailable;
  const webRenderThreadsDescription = canSelectWebRenderThreads
    ? t('viewer.renderThreadsDescription')
    : t('viewer.renderThreadsLocked');
  const accelerationStatus = isCheckingCapabilities
    ? t('viewer.hardwareAccelerationChecking')
    : acceleration === 'available'
      ? t('viewer.hardwareAccelerationDetected')
      : acceleration === 'unavailable'
        ? t('viewer.hardwareAccelerationNotDetected')
        : t('viewer.hardwareAccelerationUnknown');

  const backendOptions = [
    { value: 'auto', label: t('viewer.renderBackendAuto'), disabled: false },
    { value: 'webgl', label: t('viewer.renderBackendWebgl'), disabled: !capabilities?.webgl2 },
    {
      value: 'webgpu',
      label: t('viewer.renderBackendWebgpu'),
      disabled: !capabilities?.webgpuAdapter,
    },
  ] as const;

  return (
    <div className="flex flex-col" style={{ gap: 'var(--space-section-gap)' }}>
      {isBrowser ? (
        <SettingsCard data-testid="settings-hardware-rendering">
          <SettingsControlRow
            label={t('viewer.hardwareAccelerationLabel')}
            description={
              <span
                id="hardware-acceleration-status"
                role="status"
                aria-live="polite"
                style={{ color: canSelectEngine ? 'var(--color-success)' : undefined }}
              >
                {accelerationStatus}
              </span>
            }
            control={
              <div className="flex shrink-0 flex-col items-end gap-1 sm:flex-row sm:items-center">
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => void checkCapabilities()}
                  isLoading={isCheckingCapabilities}
                  loadingLabel={t('viewer.hardwareAccelerationChecking')}
                >
                  {t('viewer.hardwareAccelerationCheck')}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() =>
                    window.open(
                      'https://developer.chrome.com/docs/web-platform/webgpu/troubleshooting-tips',
                      '_blank',
                      'noopener,noreferrer'
                    )
                  }
                >
                  {t('viewer.hardwareAccelerationHelp')}
                </Button>
              </div>
            }
          />
          <SettingsControlRow
            divided
            label={t('viewer.renderBackendLabel')}
            htmlFor="viewer-render-engine"
            description={
              canSelectEngine
                ? t('viewer.renderBackendDescription')
                : t('viewer.renderBackendLocked')
            }
            control={
              <Select
                value={settings.viewer.renderBackend}
                disabled={!canSelectEngine}
                onValueChange={(value) => {
                  if (
                    canSelectEngine &&
                    backendOptions.some((option) => option.value === value && !option.disabled)
                  ) {
                    onViewerChange('renderBackend', value as RenderBackendPreference);
                  }
                }}
              >
                <SelectTrigger
                  id="viewer-render-engine"
                  size="sm"
                  aria-label={t('viewer.renderBackendLabel')}
                  aria-describedby="hardware-acceleration-status"
                  className="shrink-0"
                  style={{ width: '8.5rem' }}
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {backendOptions.map((option) => (
                    <SelectItem key={option.value} value={option.value} disabled={option.disabled}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            }
          />
          <SettingsControlRow
            divided
            label={t('viewer.renderThreadsLabel')}
            htmlFor="viewer-render-threads"
            description={<span id="web-render-threads-status">{webRenderThreadsDescription}</span>}
            control={
              <div className="flex shrink-0 items-center gap-2" style={{ width: '11rem' }}>
                <RangeSlider
                  id="viewer-render-threads"
                  min={1}
                  max={maxWebRenderThreads}
                  value={effectiveWebRenderThreads}
                  disabled={!canSelectWebRenderThreads}
                  aria-label={t('viewer.renderThreadsLabel')}
                  aria-describedby="web-render-threads-status"
                  aria-valuetext={t('viewer.renderThreadsValue', {
                    count: effectiveWebRenderThreads,
                  })}
                  data-testid="settings-web-render-threads"
                  onChange={(value) => {
                    if (canSelectWebRenderThreads) {
                      onViewerChange(
                        'renderThreads',
                        clampWebRenderThreads(value, hardwareConcurrency)
                      );
                    }
                  }}
                  className="min-w-0 flex-1"
                />
                <span
                  aria-hidden="true"
                  className="min-w-[2.5rem] text-right text-xs tabular-nums"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  {effectiveWebRenderThreads}
                </span>
              </div>
            }
          />
        </SettingsCard>
      ) : null}
      <ViewerCard
        title={t('viewer.3dTitle')}
        description={t('viewer.3dDescription')}
        rows={resolved3DRows}
        settings={settings}
        onViewerChange={onViewerChange}
      />
      <ViewerCard
        title={t('viewer.2dTitle')}
        description={t('viewer.2dDescription')}
        rows={viewer2DRows}
        settings={settings}
        onViewerChange={onViewerChange}
      />
    </div>
  );
}
