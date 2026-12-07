import { useState, useEffect, useRef } from 'react';
import { useAnalytics } from '../analytics/runtime';
import { getPlatform, type ExportFormat, type FileExportCompanion } from '../platform';
import { isExportValidationError } from '../services/exportErrors';
import { exportModelWithContext } from '../services/exportService';
import { t } from '../i18n';
import { useSettings } from '../stores/settingsStore';
import { captureCurrentPreview, MAIN_PREVIEW_VIEWER_ID } from '../utils/capturePreview';
import {
  Button,
  IconButton,
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
  Label,
  Text,
} from './ui';
import { TbX } from 'react-icons/tb';
import { normalizeAppError, notifyError, notifySuccess } from '../utils/notifications';
import { getExportFilename } from '../utils/exportFilename';
import { useMobileWebBackLayer } from '../hooks/useMobileWebBackNavigation';
import {
  getMultipartModelContract,
  is3dManufacturingExportFormat,
  switchMultipartModelMode,
} from '../utils/multipartModel';

interface ExportDialogProps {
  isOpen: boolean;
  onClose: () => void;
  source: string;
  workingDir?: string | null;
  previewKind?: 'mesh' | 'svg';
  initialFormat?: ExportFormat | null;
  onSourceChange?: (source: string) => void | Promise<void>;
  onRequestStepRepair?: (diagnostic: string) => void;
}

const FORMAT_OPTIONS_3D: { value: ExportFormat; label: string; ext: string }[] = [
  { value: 'stl', label: 'STL', ext: 'stl' },
  { value: 'obj', label: 'OBJ', ext: 'obj' },
  { value: 'amf', label: 'AMF', ext: 'amf' },
  { value: '3mf', label: '3MF', ext: '3mf' },
  { value: 'step', label: 'STEP', ext: 'step' },
  { value: 'png', label: 'PNG', ext: 'png' },
];

const FORMAT_OPTIONS_2D: { value: ExportFormat; label: string; ext: string }[] = [
  { value: 'svg', label: 'SVG', ext: 'svg' },
  { value: 'dxf', label: 'DXF', ext: 'dxf' },
];

function summarizeFeatures(features: string[]): string {
  const counts = new Map<string, number>();
  for (const feature of features) counts.set(feature, (counts.get(feature) ?? 0) + 1);
  return [...counts].map(([name, count]) => (count > 1 ? `${name} ×${count}` : name)).join(', ');
}

export function ExportDialog({
  isOpen,
  onClose,
  source,
  workingDir,
  previewKind,
  initialFormat,
  onSourceChange,
  onRequestStepRepair,
}: ExportDialogProps) {
  const analytics = useAnalytics();
  const [settings] = useSettings();
  const [format, setFormat] = useState<ExportFormat>(previewKind === 'svg' ? 'svg' : 'stl');
  const [stepMode, setStepMode] = useState<'exact' | 'faceted'>('exact');
  const [isExporting, setIsExporting] = useState(false);
  const [error, setError] = useState<string>('');
  const [repairFailure, setRepairFailure] = useState<{
    source: string;
    workingDir: typeof workingDir;
    message: string;
    allowAssemblyExport: boolean;
  } | null>(null);
  const [showAssemblyWarning, setShowAssemblyWarning] = useState(false);
  const exportRunRef = useRef(0);
  const isOpenRef = useRef(isOpen);
  const sourceRef = useRef(source);
  isOpenRef.current = isOpen;
  sourceRef.current = source;
  useMobileWebBackLayer(isOpen, onClose);

  // Reset format each time the dialog opens so the default reflects the current preview kind.
  // useState only runs once at mount, but this component stays mounted with isOpen=false.
  useEffect(() => {
    if (isOpen) {
      const options = previewKind === 'svg' ? FORMAT_OPTIONS_2D : FORMAT_OPTIONS_3D;
      const nextFormat = options.some((option) => option.value === initialFormat)
        ? (initialFormat as ExportFormat)
        : previewKind === 'svg'
          ? 'svg'
          : 'stl';
      setFormat(nextFormat);
      setStepMode('exact');
      setError('');
      setRepairFailure(null);
      setShowAssemblyWarning(false);
    }
  }, [initialFormat, isOpen, previewKind]);

  useEffect(() => {
    setShowAssemblyWarning(false);
    // Invalidate an export that outlived its source. This prevents an old
    // promise from saving stale geometry after an editor change.
    exportRunRef.current += 1;
    setIsExporting(false);
  }, [source]);

  useEffect(() => {
    if (!isOpen) {
      exportRunRef.current += 1;
      setIsExporting(false);
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const formatOptions = previewKind === 'svg' ? FORMAT_OPTIONS_2D : FORMAT_OPTIONS_3D;

  const performExport = async (
    exportSource: string,
    allowAssemblyExport = false,
    exportStepMode = stepMode
  ) => {
    const exportRun = ++exportRunRef.current;
    setError('');
    setRepairFailure(null);
    setIsExporting(true);

    try {
      const selectedFormat = formatOptions.find((f) => f.value === format);
      if (!selectedFormat) return;

      let exportBytes: Uint8Array;
      const additionalFiles: FileExportCompanion[] = [];
      const defaultFilename = getExportFilename(selectedFormat.ext);
      let meshedFeatures: string[] = [];

      if (format === 'png') {
        const dataUrl = await captureCurrentPreview({ viewerId: MAIN_PREVIEW_VIEWER_ID });
        if (!dataUrl) {
          throw new Error(t('export.noPreview'));
        }
        const response = await fetch(dataUrl);
        exportBytes = new Uint8Array(await response.arrayBuffer());
      } else {
        exportBytes = await exportModelWithContext({
          format,
          source: exportSource,
          workingDir,
          library: settings.library,
          allowAssemblyExport,
          stepMode: exportStepMode,
          objMaterialFilename: format === 'obj' ? getExportFilename('mtl') : undefined,
          onAdditionalFiles: (files) => additionalFiles.push(...files),
          onStepReport: (report) => {
            meshedFeatures = report.meshed;
          },
        });
      }

      // The source or dialog may have changed while the worker was running.
      // Do not write stale geometry to disk or close a newly opened dialog.
      if (
        exportRun !== exportRunRef.current ||
        !isOpenRef.current ||
        sourceRef.current !== exportSource
      ) {
        return;
      }

      await getPlatform().fileExport(
        exportBytes,
        defaultFilename,
        [{ name: selectedFormat.label, extensions: [selectedFormat.ext] }],
        additionalFiles
      );

      analytics.track('file exported', {
        format,
      });

      notifySuccess(t('export.success'), {
        toastId: 'export-success',
        description:
          format === 'obj' &&
          additionalFiles.length > 0 &&
          !getPlatform().capabilities.hasFileSystem
            ? t('export.objBundleDescription')
            : meshedFeatures.length
              ? t('export.stepMeshedRegions', { features: summarizeFeatures(meshedFeatures) })
              : undefined,
      });

      // Success - close dialog
      onClose();
    } catch (err) {
      if (
        exportRun !== exportRunRef.current ||
        !isOpenRef.current ||
        sourceRef.current !== exportSource
      ) {
        return;
      }
      const normalized = normalizeAppError(err, t('export.failure'));
      setError(normalized.message);
      if (format === 'step' && exportStepMode === 'exact' && isExportValidationError(err))
        setRepairFailure({
          source: exportSource,
          workingDir,
          message: normalized.message,
          allowAssemblyExport,
        });
      notifyError({
        operation: 'export-file',
        error: err,
        capture: !isExportValidationError(err),
        fallbackMessage: t('export.failure'),
        toastId: 'export-error',
        logLabel: '[ExportDialog] Export failed',
      });
    } finally {
      if (exportRun === exportRunRef.current) setIsExporting(false);
    }
  };

  const handleExport = async () => {
    if (
      is3dManufacturingExportFormat(format) &&
      getMultipartModelContract(source).status === 'assembly'
    ) {
      setError('');
      setShowAssemblyWarning(true);
      return;
    }
    await performExport(source);
  };

  const handleSwitchToPartsAndExport = async () => {
    try {
      const nextSource = switchMultipartModelMode(source, 'parts');
      await onSourceChange?.(nextSource);
      sourceRef.current = nextSource;
      setShowAssemblyWarning(false);
      await performExport(nextSource);
    } catch (err) {
      const normalized = normalizeAppError(err, t('export.failure'));
      setError(normalized.message);
    }
  };

  const handleExportAssembly = async () => {
    setShowAssemblyWarning(false);
    await performExport(source, true);
  };

  return (
    <div
      className="fixed inset-0 flex items-center justify-center z-50"
      style={{ backgroundColor: 'rgba(0, 0, 0, 0.5)', backdropFilter: 'blur(4px)' }}
      onClick={() => {
        if (!isExporting) onClose();
      }}
    >
      <div
        data-testid="export-dialog"
        className="rounded-xl shadow-2xl w-full max-w-md max-h-[90dvh] mx-4 flex flex-col overflow-hidden"
        style={{
          backgroundColor: 'var(--bg-secondary)',
          border: '1px solid var(--border-primary)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          className="flex items-center justify-between px-6 py-4 shrink-0"
          style={{ borderBottom: '1px solid var(--border-primary)' }}
        >
          <Text variant="section-heading" weight="medium" color="tertiary">
            {t('export.title')}
          </Text>
          <IconButton size="sm" onClick={onClose} disabled={isExporting} title={t('common.close')}>
            <TbX size={16} />
          </IconButton>
        </div>

        <div className="px-6 py-5 space-y-4 overflow-y-auto">
          <div>
            <Label className="mb-2">{t('export.format')}</Label>
            <Select
              value={format}
              onValueChange={(v) => {
                setFormat(v as ExportFormat);
                setShowAssemblyWarning(false);
              }}
              disabled={isExporting}
            >
              <SelectTrigger data-testid="export-format-select">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {formatOptions.map((opt) => (
                  <SelectItem
                    key={opt.value}
                    value={opt.value}
                    data-testid={`format-option-${opt.value}`}
                  >
                    {opt.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {format === 'step' && (
            <div
              className="px-4 py-3 rounded-lg text-xs leading-relaxed"
              style={{
                backgroundColor: 'var(--bg-tertiary)',
                border: '1px solid var(--border-primary)',
                color: 'var(--text-tertiary)',
              }}
              data-testid="export-step-notice"
            >
              <Label htmlFor="step-mode">{t('export.stepMode')}</Label>
              <select
                id="step-mode"
                data-testid="export-step-mode"
                value={stepMode}
                disabled={isExporting}
                onChange={(event) => setStepMode(event.target.value as 'exact' | 'faceted')}
                className="block w-full my-2 p-2 rounded text-sm"
                style={{
                  background: 'var(--bg-primary)',
                  color: 'var(--text-primary)',
                  border: '1px solid var(--border-primary)',
                }}
              >
                <option value="exact">{t('export.stepExact')}</option>
                <option value="faceted">{t('export.stepFaceted')}</option>
              </select>
              {t(stepMode === 'exact' ? 'export.stepExactNotice' : 'export.stepNotice')}
            </div>
          )}

          {showAssemblyWarning && (
            <div
              className="px-4 py-3 rounded-lg text-sm leading-relaxed"
              style={{
                backgroundColor: 'color-mix(in srgb, var(--color-warning) 10%, transparent)',
                border: '1px solid color-mix(in srgb, var(--color-warning) 35%, transparent)',
                color: 'var(--text-primary)',
              }}
              data-testid="export-assembly-warning"
            >
              {t('export.assemblyModeWarning')}
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="whitespace-pre-line break-words px-4 py-3 rounded-lg text-sm"
              style={{
                backgroundColor: 'rgba(220, 50, 47, 0.1)',
                border: '1px solid rgba(220, 50, 47, 0.3)',
                color: 'var(--color-error)',
              }}
            >
              {error}
            </div>
          )}
          {format === 'step' &&
            stepMode === 'exact' &&
            repairFailure &&
            repairFailure.source === source &&
            repairFailure.workingDir === workingDir && (
              <div className="space-y-2">
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="secondary"
                    disabled={isExporting}
                    data-testid="export-step-use-faceted"
                    onClick={() => {
                      setStepMode('faceted');
                      void performExport(
                        repairFailure.source,
                        repairFailure.allowAssemblyExport,
                        'faceted'
                      );
                    }}
                  >
                    {t('export.stepUseFaceted')}
                  </Button>
                  {onRequestStepRepair && (
                    <Button
                      variant="secondary"
                      disabled={isExporting}
                      data-testid="export-step-ai-repair"
                      onClick={() => {
                        onRequestStepRepair(repairFailure.message);
                        onClose();
                      }}
                    >
                      {t('export.stepAiRepair')}
                    </Button>
                  )}
                </div>
                <p className="text-xs" style={{ color: 'var(--text-tertiary)' }}>
                  {t(
                    onRequestStepRepair ? 'export.stepAiRepairNotice' : 'export.stepFacetedNotice'
                  )}
                </p>
              </div>
            )}
        </div>

        {/* Footer */}
        <div
          className={`flex gap-2 px-6 py-3 shrink-0 ${
            showAssemblyWarning ? 'flex-col items-stretch' : 'items-center justify-end'
          }`}
          style={{ borderTop: '1px solid var(--border-primary)' }}
        >
          {showAssemblyWarning ? (
            <>
              {/* Long choices stack full-width so labels never wrap inside fixed-height buttons. */}
              <Button
                variant="primary"
                onClick={handleSwitchToPartsAndExport}
                disabled={isExporting}
                className="w-full whitespace-nowrap"
                data-testid="export-switch-to-parts"
                data-new-user-guide-target="export-confirm"
              >
                {isExporting ? t('export.exporting') : t('export.switchToParts')}
              </Button>
              <Button
                variant="secondary"
                onClick={handleExportAssembly}
                disabled={isExporting}
                className="w-full whitespace-nowrap"
                data-testid="export-assembly-anyway"
              >
                {t('export.exportAssembly')}
              </Button>
              <Button
                variant="ghost"
                onClick={() => setShowAssemblyWarning(false)}
                disabled={isExporting}
                className="w-full whitespace-nowrap"
              >
                {t('export.dismissModeWarning')}
              </Button>
            </>
          ) : (
            <>
              <Button
                variant="primary"
                onClick={handleExport}
                disabled={isExporting}
                data-testid="export-confirm-button"
                data-new-user-guide-target="export-confirm"
              >
                {isExporting ? t('export.exporting') : t('export.action')}
              </Button>
              <Button variant="ghost" onClick={onClose} disabled={isExporting}>
                {t('common.cancel')}
              </Button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
