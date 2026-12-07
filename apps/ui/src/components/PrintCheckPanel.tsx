import { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  TbAlertTriangle,
  TbArrowBackUp,
  TbCalculator,
  TbCheck,
  TbChevronRight,
  TbDownload,
  TbInfoCircle,
  TbPhotoScan,
  TbPrinter,
  TbRefresh,
  TbRestore,
  TbTool,
  TbX,
} from 'react-icons/tb';
import { useI18n } from '../i18n';
import {
  MATERIAL_PRESETS,
  PRINTER_PRESETS,
  type MaterialId,
  type PrintAnalysisResult,
  type PrintEnvironment,
  type PrintIssue,
  type PrintRisk,
  type PrintStrategy,
  type PrinterId,
} from '../services/printAnalysis';
import {
  calculatePrintCost,
  recognizeSlicerScreenshot,
  type ParsedSlicerSummary,
} from '../services/printCost';
import type { MeshRepairReport } from '../services/meshRepair';
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
  Button,
  IconButton,
  Input,
  SegmentedControl,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Text,
} from './ui';
import './PrintCheckPanel.css';

type PrintCheckTab = 'analysis' | 'cost';
type CostInputMode = 'model' | 'manual';
export type MeshRepairStatus = 'idle' | 'repairing' | 'complete' | 'partial' | 'error';

interface PrintCheckPanelProps {
  analysis: PrintAnalysisResult | null;
  environment: PrintEnvironment;
  issue: PrintIssue;
  strategy: PrintStrategy;
  choosingBase: boolean;
  showOverhang: boolean;
  showMeshIssues: boolean;
  meshRepairStatus: MeshRepairStatus;
  meshRepairReport: MeshRepairReport | null;
  meshRepairError: string | null;
  onEnvironmentChange: (environment: PrintEnvironment) => void;
  onIssueChange: (issue: PrintIssue) => void;
  onStrategyChange: (strategy: PrintStrategy) => void;
  onChoosingBaseChange: (active: boolean) => void;
  onShowOverhangChange: (visible: boolean) => void;
  onShowMeshIssuesChange: (visible: boolean) => void;
  onRestoreOrientation: () => void;
  onRecommendOrientation: () => void;
  onReanalyze: () => void;
  onRepairMesh: () => void;
  onUndoMeshRepair: () => void;
  onExportRepairedMesh: (format: 'stl' | '3mf') => void;
  onClose: () => void;
}

const ISSUE_OPTIONS: PrintIssue[] = [
  'auto',
  'support-removal',
  'extrusion',
  'stringing',
  'warping',
  'layer-split',
  'bridging',
  'surface',
  'tolerance',
];

const NUMBER_FORMAT = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });

function formatMetric(value: number, digits = 1) {
  if (!Number.isFinite(value)) return '—';
  return new Intl.NumberFormat(undefined, { maximumFractionDigits: digits }).format(value);
}

function PrintCheckSelect<T extends string>({
  label,
  value,
  options,
  onValueChange,
  testId,
}: {
  label: string;
  value: T;
  options: Array<{ value: T; label: string }>;
  onValueChange: (value: T) => void;
  testId?: string;
}) {
  const labelId = useId();

  return (
    <div className="print-check-select">
      <span id={labelId} className="print-check-select__label">
        {label}
      </span>
      <Select value={value} onValueChange={(nextValue) => onValueChange(nextValue as T)}>
        <SelectTrigger
          size="sm"
          className="print-check-select__trigger"
          aria-labelledby={labelId}
          data-testid={testId}
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent className="print-check-select__content" align="start">
          {options.map((option) => (
            <SelectItem
              key={option.value}
              className="print-check-select__item"
              value={option.value}
            >
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

function NumberField({
  label,
  value,
  onChange,
  min = 0,
  step = 0.1,
  suffix,
  disabled = false,
}: {
  label: string;
  value: number;
  onChange: (value: number) => void;
  min?: number;
  step?: number;
  suffix?: string;
  disabled?: boolean;
}) {
  const displayValue = Number.isFinite(value) ? Math.round(value * 100) / 100 : 0;

  return (
    <label className="print-check-field">
      <span className="print-check-field__label">{label}</span>
      <span className="print-check-field__control">
        <Input
          type="number"
          min={min}
          step={step}
          value={displayValue}
          readOnly={disabled}
          aria-readonly={disabled || undefined}
          onChange={(event) => {
            if (!disabled) onChange(Number(event.target.value));
          }}
        />
        {suffix ? <span className="print-check-field__suffix">{suffix}</span> : null}
      </span>
    </label>
  );
}

function RiskRow({
  risk,
  analysis,
  environment,
}: {
  risk: PrintRisk;
  analysis: PrintAnalysisResult;
  environment: PrintEnvironment;
}) {
  const { t } = useI18n();
  const isPass = risk.severity === 'pass';
  const isError = risk.severity === 'error';
  const Icon = isPass ? TbCheck : TbAlertTriangle;
  const semanticColor = isPass
    ? 'var(--color-success)'
    : isError
      ? 'var(--color-error)'
      : 'var(--color-warning)';

  const descriptions = {
    'mesh-integrity': isPass
      ? t('printCheck.meshIntegrity.closed')
      : t('printCheck.meshIntegrity.issueSummary'),
    overhang: isPass ? t('printCheck.risk.overhangPass') : t('printCheck.risk.overhangWarning'),
    'bed-contact': isPass
      ? t('printCheck.risk.bedContactPass')
      : t('printCheck.risk.bedContactWarning'),
    'build-volume': t('printCheck.risk.buildVolume'),
    'thin-feature': t('printCheck.risk.thinFeature'),
    'tall-model': t('printCheck.risk.tallModel'),
  } as const;
  const titles = {
    'mesh-integrity': t('printCheck.meshIntegrity.title'),
    overhang: t('printCheck.risk.overhang'),
    'bed-contact': t('printCheck.risk.bed-contact'),
    'build-volume': t('printCheck.risk.build-volume'),
    'thin-feature': t('printCheck.risk.thin-feature'),
    'tall-model': t('printCheck.risk.tall-model'),
  } as const;
  const printer = PRINTER_PRESETS[environment.printerId];
  const details = {
    'mesh-integrity': {
      evidence: t('printCheck.riskDetail.meshIntegrityEvidence', {
        count: analysis.meshIntegrity.affectedTriangleCount,
      }),
      action: t('printCheck.riskDetail.meshIntegrityAction'),
    },
    overhang: {
      evidence: t('printCheck.riskDetail.overhangEvidence', {
        ratio: formatMetric(analysis.overhangRatio * 100),
      }),
      action: t(
        isPass ? 'printCheck.riskDetail.overhangPassAction' : 'printCheck.riskDetail.overhangAction'
      ),
    },
    'bed-contact': {
      evidence: t('printCheck.riskDetail.bedContactEvidence', {
        ratio: formatMetric(analysis.bottomContactRatio * 100),
      }),
      action: t(
        isPass
          ? 'printCheck.riskDetail.bedContactPassAction'
          : 'printCheck.riskDetail.bedContactAction'
      ),
    },
    'build-volume': {
      evidence: t('printCheck.riskDetail.buildVolumeEvidence', {
        model: `${formatMetric(analysis.dimensionsMm.width)} × ${formatMetric(
          analysis.dimensionsMm.depth
        )} × ${formatMetric(analysis.dimensionsMm.height)} mm`,
        printer: `${printer.buildVolumeMm.join(' × ')} mm`,
      }),
      action: t('printCheck.riskDetail.buildVolumeAction'),
    },
    'thin-feature': {
      evidence: t('printCheck.riskDetail.thinFeatureEvidence', {
        size: formatMetric(risk.value ?? Math.min(...Object.values(analysis.dimensionsMm))),
        limit: formatMetric(environment.nozzleMm * 2),
      }),
      action: t('printCheck.riskDetail.thinFeatureAction'),
    },
    'tall-model': {
      evidence: t('printCheck.riskDetail.tallModelEvidence', {
        ratio: formatMetric(risk.value ?? 0),
      }),
      action: t('printCheck.riskDetail.tallModelAction'),
    },
  } as const;

  return (
    <AccordionItem className="print-check-risk-item" value={risk.code}>
      <AccordionTrigger className="print-check-risk-row">
        <Icon aria-hidden size={17} style={{ color: semanticColor }} />
        <span className="min-w-0 flex-1">
          <span className="print-check-risk-row__title">{titles[risk.code]}</span>
          <span className="print-check-risk-row__description">{descriptions[risk.code]}</span>
        </span>
        {risk.code === 'overhang' && risk.value !== undefined ? (
          <span className="print-check-badge" style={{ color: semanticColor }}>
            {formatMetric(risk.value * 100)}%
          </span>
        ) : (
          <span className="print-check-badge" style={{ color: semanticColor }}>
            {isPass ? t('printCheck.pass') : t('printCheck.riskLabel')}
          </span>
        )}
        <TbChevronRight
          className="print-check-risk-row__chevron"
          aria-hidden
          size={15}
          style={{ color: 'var(--text-tertiary)' }}
        />
      </AccordionTrigger>
      <AccordionContent className="print-check-risk-detail">
        <div>
          <strong>{t('printCheck.riskDetail.evidenceHeading')}</strong>
          <span>{details[risk.code].evidence}</span>
        </div>
        <div>
          <strong>{t('printCheck.riskDetail.actionHeading')}</strong>
          <span>{details[risk.code].action}</span>
        </div>
      </AccordionContent>
    </AccordionItem>
  );
}

function MeshIntegrityCard({
  analysis,
  meshRepairStatus,
  meshRepairReport,
  meshRepairError,
  onRepairMesh,
  onUndoMeshRepair,
  onExportRepairedMesh,
}: {
  analysis: PrintAnalysisResult;
  meshRepairStatus: MeshRepairStatus;
  meshRepairReport: MeshRepairReport | null;
  meshRepairError: string | null;
  onRepairMesh: () => void;
  onUndoMeshRepair: () => void;
  onExportRepairedMesh: (format: 'stl' | '3mf') => void;
}) {
  const { t } = useI18n();
  const integrity = analysis.meshIntegrity;
  const isClosed = integrity.isManufacturingClosed;
  const hasAppliedRepair = meshRepairStatus === 'complete' || meshRepairStatus === 'partial';
  const isRepairing = meshRepairStatus === 'repairing';
  const semanticColor =
    meshRepairStatus === 'partial'
      ? 'var(--color-warning)'
      : isClosed
        ? 'var(--color-success)'
        : 'var(--color-error)';
  const Icon = isClosed ? TbCheck : TbAlertTriangle;
  const metrics = [
    [t('printCheck.meshIntegrity.boundaryEdges'), integrity.boundaryEdgeCount, true],
    [t('printCheck.meshIntegrity.nonManifoldEdges'), integrity.nonManifoldEdgeCount, true],
    [t('printCheck.meshIntegrity.degenerateFaces'), integrity.degenerateTriangleCount, true],
    [t('printCheck.meshIntegrity.duplicateFaces'), integrity.duplicateTriangleCount, true],
    [t('printCheck.meshIntegrity.invalidVertices'), integrity.invalidVertexCount, true],
    [t('printCheck.meshIntegrity.shells'), integrity.shellCount, false],
  ] as const;

  return (
    <div
      className={`print-check-mesh-card${isClosed ? ' is-pass' : ' is-error'}${
        meshRepairStatus === 'partial' ? ' is-partial' : ''
      }`}
      data-testid="print-check-mesh-integrity"
    >
      <div className="print-check-mesh-card__header">
        <Icon aria-hidden size={18} style={{ color: semanticColor }} />
        <div>
          <strong>{t('printCheck.meshIntegrity.title')}</strong>
          <span>
            {isClosed
              ? t('printCheck.meshIntegrity.closed')
              : t('printCheck.meshIntegrity.affectedFaces', {
                  count: integrity.affectedTriangleCount,
                })}
          </span>
        </div>
        <span className="print-check-mesh-card__status" style={{ color: semanticColor }}>
          {meshRepairStatus === 'complete'
            ? t('printCheck.meshRepair.complete')
            : meshRepairStatus === 'partial'
              ? t('printCheck.meshRepair.partial')
              : isClosed
                ? t('printCheck.pass')
                : t('printCheck.meshIntegrity.repairNeeded')}
        </span>
      </div>
      <div className="print-check-mesh-card__metrics">
        {metrics.map(([label, value, highlightIssue]) => (
          <div key={label}>
            <span>{label}</span>
            <strong className={value > 0 && highlightIssue ? 'has-issue' : ''}>
              {NUMBER_FORMAT.format(value)}
            </strong>
          </div>
        ))}
      </div>
      {!isClosed && !hasAppliedRepair ? (
        <p>{t('printCheck.meshIntegrity.repairHint')}</p>
      ) : (
        <p>
          {hasAppliedRepair
            ? t('printCheck.meshRepair.sourceSafe')
            : t('printCheck.meshIntegrity.closedHint')}
        </p>
      )}
      {!isClosed && !hasAppliedRepair ? (
        <div className="print-check-mesh-repair__start">
          <Button
            size="sm"
            variant="primary"
            isLoading={isRepairing}
            loadingLabel={t('printCheck.meshRepair.repairing')}
            onClick={onRepairMesh}
            data-testid="print-check-repair-mesh"
          >
            <TbTool aria-hidden size={14} />
            {t('printCheck.meshRepair.action')}
          </Button>
          <span>{t('printCheck.meshRepair.scope')}</span>
        </div>
      ) : null}
      {meshRepairStatus === 'error' ? (
        <div className="print-check-mesh-repair__error" role="alert">
          {meshRepairError || t('printCheck.meshRepair.error')}
        </div>
      ) : null}
      {hasAppliedRepair && meshRepairReport ? (
        <div className="print-check-mesh-repair" data-testid="print-check-repair-result">
          <div className="print-check-mesh-repair__summary">
            <TbTool aria-hidden size={16} style={{ color: semanticColor }} />
            <div>
              <strong>
                {meshRepairStatus === 'complete'
                  ? t('printCheck.meshRepair.completeHeading')
                  : t('printCheck.meshRepair.partialHeading')}
              </strong>
              <span>
                {t('printCheck.meshRepair.summary', {
                  removed:
                    meshRepairReport.removedInvalidTriangleCount +
                    meshRepairReport.removedDegenerateTriangleCount +
                    meshRepairReport.removedDuplicateTriangleCount,
                  welded: meshRepairReport.weldedVertexCount,
                  holes: meshRepairReport.filledHoleCount,
                  oriented: meshRepairReport.reorientedTriangleCount,
                })}
              </span>
            </div>
          </div>
          <div className="print-check-mesh-repair__comparison">
            {[
              {
                label: t('printCheck.meshIntegrity.boundaryEdges'),
                before: meshRepairReport.before.boundaryEdgeCount,
                after: meshRepairReport.after.boundaryEdgeCount,
              },
              {
                label: t('printCheck.meshIntegrity.nonManifoldEdges'),
                before: meshRepairReport.before.nonManifoldEdgeCount,
                after: meshRepairReport.after.nonManifoldEdgeCount,
              },
              {
                label: t('printCheck.meshIntegrity.degenerateFaces'),
                before: meshRepairReport.before.degenerateTriangleCount,
                after: meshRepairReport.after.degenerateTriangleCount,
              },
              {
                label: t('printCheck.meshIntegrity.duplicateFaces'),
                before: meshRepairReport.before.duplicateTriangleCount,
                after: meshRepairReport.after.duplicateTriangleCount,
              },
            ].map((metric) => (
              <div className="print-check-mesh-repair__comparison-item" key={metric.label}>
                <span>{metric.label}</span>
                <strong className={metric.after < metric.before ? 'is-improved' : undefined}>
                  {NUMBER_FORMAT.format(metric.before)} → {NUMBER_FORMAT.format(metric.after)}
                </strong>
              </div>
            ))}
          </div>
          {meshRepairStatus === 'partial' ? <p>{t('printCheck.meshRepair.partialHint')}</p> : null}
          <div className="print-check-mesh-repair__actions">
            <Button size="sm" variant="secondary" onClick={onUndoMeshRepair}>
              <TbArrowBackUp aria-hidden size={14} />
              {t('printCheck.meshRepair.undo')}
            </Button>
            <Button size="sm" variant="secondary" onClick={() => onExportRepairedMesh('stl')}>
              <TbDownload aria-hidden size={14} />
              STL
            </Button>
            <Button size="sm" variant="secondary" onClick={() => onExportRepairedMesh('3mf')}>
              <TbDownload aria-hidden size={14} />
              3MF
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function AnalysisTab({
  analysis,
  environment,
  issue,
  strategy,
  choosingBase,
  showOverhang,
  showMeshIssues,
  onEnvironmentChange,
  onIssueChange,
  onStrategyChange,
  onChoosingBaseChange,
  onShowOverhangChange,
  onShowMeshIssuesChange,
  onRestoreOrientation,
  onRecommendOrientation,
  onReanalyze,
  meshRepairStatus,
  meshRepairReport,
  meshRepairError,
  onRepairMesh,
  onUndoMeshRepair,
  onExportRepairedMesh,
}: Omit<PrintCheckPanelProps, 'onClose'>) {
  const { locale, t } = useI18n();
  const issueHelpId = useId();
  const [issueHelpOpen, setIssueHelpOpen] = useState(false);
  const warningCount = analysis?.risks.filter((risk) => risk.severity !== 'pass').length ?? 0;
  const issueLabels: Record<PrintIssue, string> = {
    auto: t('printCheck.issue.auto'),
    'support-removal': t('printCheck.issue.support-removal'),
    extrusion: t('printCheck.issue.extrusion'),
    stringing: t('printCheck.issue.stringing'),
    warping: t('printCheck.issue.warping'),
    'layer-split': t('printCheck.issue.layer-split'),
    bridging: t('printCheck.issue.bridging'),
    surface: t('printCheck.issue.surface'),
    tolerance: t('printCheck.issue.tolerance'),
  };
  const suggestionLabels = {
    'mesh-repair': t('printCheck.suggestion.mesh-repair'),
    support: t('printCheck.suggestion.support'),
    'layer-height': t('printCheck.suggestion.layer-height'),
    adhesion: t('printCheck.suggestion.adhesion'),
    orientation: t('printCheck.suggestion.orientation'),
    temperature: t('printCheck.suggestion.temperature'),
    retraction: t('printCheck.suggestion.retraction'),
    flow: t('printCheck.suggestion.flow'),
    'bridge-speed': t('printCheck.suggestion.bridge-speed'),
    'wall-compensation': t('printCheck.suggestion.wall-compensation'),
  } as const;
  const translatedSuggestionValues: Record<string, string> = {
    off: t('printCheck.value.off'),
    critical: t('printCheck.value.critical'),
    keep: t('printCheck.value.keep'),
    skirt: t('printCheck.value.skirt'),
    brim: t('printCheck.value.brim'),
    current: t('printCheck.value.current'),
    recommended: t('printCheck.value.recommended'),
    default: t('printCheck.value.default'),
    calibrate: t('printCheck.value.calibrate'),
    tune: t('printCheck.value.tune'),
    detected: t('printCheck.value.detected'),
    repair: t('printCheck.value.repair'),
  };

  return (
    <div className="print-check-tab-content">
      <section className="print-check-section">
        <div className="print-check-section__heading">
          <Text variant="caption" weight="semibold">
            {t('printCheck.environment')}
          </Text>
        </div>
        <div className="print-check-environment-grid">
          <PrintCheckSelect
            label={t('printCheck.printer')}
            value={environment.printerId}
            options={Object.values(PRINTER_PRESETS).map((printer) => ({
              value: printer.id,
              label: locale === 'en' ? printer.nameEn : printer.nameZh,
            }))}
            onValueChange={(printerId: PrinterId) =>
              onEnvironmentChange({ ...environment, printerId })
            }
            testId="print-check-printer-select"
          />
          <PrintCheckSelect
            label={t('printCheck.nozzle')}
            value={String(environment.nozzleMm)}
            options={[0.2, 0.4, 0.6, 0.8].map((size) => ({
              value: String(size),
              label: `${size.toFixed(1)} mm`,
            }))}
            onValueChange={(nozzleMm) =>
              onEnvironmentChange({ ...environment, nozzleMm: Number(nozzleMm) })
            }
            testId="print-check-nozzle-select"
          />
          <PrintCheckSelect
            label={t('printCheck.material')}
            value={environment.materialId}
            options={Object.values(MATERIAL_PRESETS).map((material) => ({
              value: material.id,
              label: material.name,
            }))}
            onValueChange={(materialId: MaterialId) =>
              onEnvironmentChange({ ...environment, materialId })
            }
            testId="print-check-material-select"
          />
          <PrintCheckSelect
            label={t('printCheck.layerHeight')}
            value={String(environment.layerHeightMm)}
            options={[0.08, 0.12, 0.16, 0.2, 0.28].map((height) => ({
              value: String(height),
              label: `${height.toFixed(2)} mm`,
            }))}
            onValueChange={(layerHeightMm) =>
              onEnvironmentChange({ ...environment, layerHeightMm: Number(layerHeightMm) })
            }
            testId="print-check-layer-height-select"
          />
        </div>
      </section>

      <section className="print-check-section">
        <div className="print-check-section__heading">
          <Text variant="caption" weight="semibold">
            {t('printCheck.issueHeading')}
          </Text>
          <IconButton
            size="sm"
            className="print-check-section__info-button"
            isActive={issueHelpOpen}
            title={t('printCheck.issueHelp.toggle')}
            aria-expanded={issueHelpOpen}
            aria-controls={issueHelpId}
            onClick={() => setIssueHelpOpen((current) => !current)}
          >
            <TbInfoCircle aria-hidden size={15} />
          </IconButton>
        </div>
        <div
          className="print-check-issue-grid"
          role="group"
          aria-label={t('printCheck.issueHeading')}
        >
          {ISSUE_OPTIONS.map((option) => (
            <Button
              key={option}
              type="button"
              size="sm"
              variant="secondary"
              isActive={issue === option}
              aria-pressed={issue === option}
              onClick={() => onIssueChange(option)}
            >
              {issueLabels[option]}
            </Button>
          ))}
        </div>
        {issueHelpOpen ? (
          <div id={issueHelpId} className="print-check-issue-help" role="note">
            <strong>{t('printCheck.issueHelp.title')}</strong>
            <span>{t('printCheck.issueHelp.body')}</span>
            <small>{t('printCheck.issueHelp.note')}</small>
          </div>
        ) : null}
      </section>

      <section className="print-check-section">
        <div className="print-check-section__heading">
          <Text variant="caption" weight="semibold">
            {t('printCheck.orientation')}
          </Text>
          <div className="print-check-overlay-toggles">
            <label className="print-check-overlay-toggle">
              <input
                type="checkbox"
                checked={showOverhang}
                onChange={(event) => onShowOverhangChange(event.target.checked)}
              />
              <span>{t('printCheck.showOverhang')}</span>
            </label>
            <label className="print-check-overlay-toggle is-mesh">
              <input
                type="checkbox"
                checked={showMeshIssues}
                onChange={(event) => onShowMeshIssuesChange(event.target.checked)}
              />
              <span>{t('printCheck.showMeshIssues')}</span>
            </label>
          </div>
        </div>
        <div className="print-check-orientation-actions">
          <Button size="sm" variant="secondary" onClick={onRestoreOrientation}>
            <TbRestore aria-hidden size={14} />
            {t('printCheck.restoreOrientation')}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            isActive={choosingBase}
            onClick={() => onChoosingBaseChange(!choosingBase)}
          >
            {choosingBase ? t('printCheck.chooseBaseActive') : t('printCheck.chooseBase')}
          </Button>
          <Button size="sm" variant="secondary" onClick={onRecommendOrientation}>
            {t('printCheck.recommendOrientation')}
          </Button>
        </div>
        <SegmentedControl
          size="sm"
          density="compact"
          aria-label={t('printCheck.strategy')}
          value={strategy}
          onChange={onStrategyChange}
          options={[
            { value: 'balanced', label: t('printCheck.strategy.balanced') },
            { value: 'support', label: t('printCheck.strategy.support') },
            { value: 'surface', label: t('printCheck.strategy.surface') },
          ]}
        />
      </section>

      {!analysis ? (
        <div className="print-check-empty-state">
          <TbPrinter aria-hidden size={28} />
          <Text variant="body" weight="semibold">
            {t('printCheck.noModel')}
          </Text>
          <Text variant="caption" color="tertiary">
            {t('printCheck.noModelDescription')}
          </Text>
        </div>
      ) : (
        <>
          <section className="print-check-score-section">
            <div>
              <span className="print-check-score-label">{t('printCheck.score')}</span>
              <strong className="print-check-score-value">{analysis.score}</strong>
              <span className="print-check-score-total">/100</span>
            </div>
            <div className="print-check-risk-summary">
              {warningCount > 0 ? (
                <TbAlertTriangle aria-hidden size={17} style={{ color: 'var(--color-warning)' }} />
              ) : (
                <TbCheck aria-hidden size={17} style={{ color: 'var(--color-success)' }} />
              )}
              <span>
                {warningCount > 0
                  ? t('printCheck.riskCount', { count: warningCount })
                  : t('printCheck.allPassed')}
              </span>
            </div>
          </section>

          <div className="print-check-metrics" data-testid="print-check-metrics">
            <div>
              <span>{t('printCheck.metric.size')}</span>
              <strong>
                {formatMetric(analysis.dimensionsMm.width)}×
                {formatMetric(analysis.dimensionsMm.depth)}×
                {formatMetric(analysis.dimensionsMm.height)} mm
              </strong>
            </div>
            <div>
              <span>{t('printCheck.metric.volume')}</span>
              <strong>{formatMetric(analysis.volumeMm3 / 1000)} cm³</strong>
            </div>
            <div>
              <span>{t('printCheck.metric.triangles')}</span>
              <strong>{NUMBER_FORMAT.format(analysis.triangleCount)}</strong>
            </div>
            <div>
              <span>{t('printCheck.metric.bed')}</span>
              <strong>{formatMetric(analysis.bottomContactAreaMm2)} mm²</strong>
            </div>
            <div>
              <span>{t('printCheck.metric.overhang')}</span>
              <strong>{formatMetric(analysis.overhangRatio * 100)}%</strong>
            </div>
          </div>

          <section className="print-check-section">
            <div className="print-check-section__heading">
              <Text variant="caption" weight="semibold">
                {t('printCheck.riskHeading')}
              </Text>
            </div>
            <MeshIntegrityCard
              analysis={analysis}
              meshRepairStatus={meshRepairStatus}
              meshRepairReport={meshRepairReport}
              meshRepairError={meshRepairError}
              onRepairMesh={onRepairMesh}
              onUndoMeshRepair={onUndoMeshRepair}
              onExportRepairedMesh={onExportRepairedMesh}
            />
            <Accordion type="single" collapsible className="print-check-risk-list">
              {analysis.risks
                .filter((risk) => risk.code !== 'mesh-integrity')
                .slice(0, 4)
                .map((risk) => (
                  <RiskRow
                    key={risk.code}
                    risk={risk}
                    analysis={analysis}
                    environment={environment}
                  />
                ))}
            </Accordion>
          </section>

          <section className="print-check-section">
            <div className="print-check-section__heading">
              <Text variant="caption" weight="semibold">
                {t('printCheck.suggestions')}
              </Text>
            </div>
            <div className="print-check-suggestion-list">
              {analysis.suggestions.map((suggestion) => (
                <div key={suggestion.code}>
                  <span>{suggestionLabels[suggestion.code]}</span>
                  <span>
                    {translatedSuggestionValues[suggestion.current] ?? suggestion.current}
                  </span>
                  <span>→</span>
                  <strong>
                    {translatedSuggestionValues[suggestion.recommended] ?? suggestion.recommended}
                  </strong>
                </div>
              ))}
            </div>
          </section>
        </>
      )}

      <div className="print-check-sticky-action">
        <Button variant="primary" className="w-full" onClick={onReanalyze} disabled={!analysis}>
          <TbRefresh aria-hidden size={15} />
          {t('printCheck.reanalyze')}
        </Button>
      </div>
    </div>
  );
}

function applyParsedSummary(
  parsed: ParsedSlicerSummary,
  setters: {
    setModelWeightG: (value: number) => void;
    setSupportWeightG: (value: number) => void;
    setPurgeWeightG: (value: number) => void;
    setOtherWeightG: (value: number) => void;
    setPrintHours: (value: number) => void;
  }
) {
  if (parsed.modelWeightG !== undefined) setters.setModelWeightG(parsed.modelWeightG);
  if (parsed.supportWeightG !== undefined) setters.setSupportWeightG(parsed.supportWeightG);
  if (parsed.purgeWeightG !== undefined) setters.setPurgeWeightG(parsed.purgeWeightG);
  if (parsed.otherWeightG !== undefined) setters.setOtherWeightG(parsed.otherWeightG);
  if (parsed.printHours !== undefined) setters.setPrintHours(parsed.printHours);
}

function CostTab({
  analysis,
  environment,
}: Pick<PrintCheckPanelProps, 'analysis' | 'environment'>) {
  const { t } = useI18n();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [inputMode, setInputMode] = useState<CostInputMode>('model');
  const [materialId, setMaterialId] = useState<MaterialId>(environment.materialId);
  const [infillPercent, setInfillPercent] = useState(15);
  const [modelWeightG, setModelWeightG] = useState(0);
  const [supportWeightG, setSupportWeightG] = useState(0);
  const [purgeWeightG, setPurgeWeightG] = useState(0);
  const [otherWeightG, setOtherWeightG] = useState(0);
  const [spoolPrice, setSpoolPrice] = useState(MATERIAL_PRESETS[materialId].defaultSpoolPrice);
  const [spoolNetWeightG, setSpoolNetWeightG] = useState(1000);
  const [printHours, setPrintHours] = useState(3.5);
  const [averagePowerW, setAveragePowerW] = useState(120);
  const [electricityPrice, setElectricityPrice] = useState(0.6);
  const [ocrState, setOcrState] = useState<
    | { kind: 'idle' }
    | { kind: 'loading'; progress: number }
    | { kind: 'success' }
    | { kind: 'error' }
  >({ kind: 'idle' });

  useEffect(() => {
    setMaterialId(environment.materialId);
    setSpoolPrice(MATERIAL_PRESETS[environment.materialId].defaultSpoolPrice);
  }, [environment.materialId]);

  const result = useMemo(
    () =>
      calculatePrintCost({
        materialId,
        modelVolumeMm3: analysis?.volumeMm3 ?? 0,
        infillPercent,
        modelWeightG: inputMode === 'manual' ? modelWeightG : undefined,
        supportWeightG,
        purgeWeightG,
        otherWeightG,
        spoolPrice,
        spoolNetWeightG,
        printHours,
        averagePowerW,
        electricityPricePerKwh: electricityPrice,
      }),
    [
      analysis?.volumeMm3,
      averagePowerW,
      electricityPrice,
      infillPercent,
      inputMode,
      materialId,
      modelWeightG,
      otherWeightG,
      printHours,
      purgeWeightG,
      spoolNetWeightG,
      spoolPrice,
      supportWeightG,
    ]
  );

  const handleOcrFile = async (file: File | undefined) => {
    if (!file) return;
    setOcrState({ kind: 'loading', progress: 0 });
    try {
      const recognized = await recognizeSlicerScreenshot(file, ({ progress }) => {
        setOcrState({ kind: 'loading', progress });
      });
      applyParsedSummary(recognized.parsed, {
        setModelWeightG,
        setSupportWeightG,
        setPurgeWeightG,
        setOtherWeightG,
        setPrintHours,
      });
      setInputMode('manual');
      setOcrState({ kind: 'success' });
    } catch (error) {
      console.error('[PrintCheck] Failed to recognize slicer screenshot:', error);
      setOcrState({ kind: 'error' });
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  return (
    <div className="print-check-tab-content print-check-cost-tab">
      <section className="print-check-section">
        <div className="print-check-section__heading">
          <Text variant="caption" weight="semibold">
            {t('printCheck.cost.inputMode')}
          </Text>
        </div>
        <SegmentedControl
          value={inputMode}
          onChange={setInputMode}
          size="sm"
          options={[
            { value: 'model', label: t('printCheck.cost.modelEstimate') },
            { value: 'manual', label: t('printCheck.cost.manual') },
          ]}
        />
        <input
          ref={fileInputRef}
          className="sr-only"
          type="file"
          tabIndex={-1}
          aria-hidden="true"
          accept="image/png,image/jpeg,image/webp"
          onChange={(event) => void handleOcrFile(event.target.files?.[0])}
        />
        <Button
          variant="secondary"
          size="sm"
          className="w-full"
          isLoading={ocrState.kind === 'loading'}
          loadingLabel={t('printCheck.cost.recognizing', {
            percent: ocrState.kind === 'loading' ? Math.round(ocrState.progress * 100) : 0,
          })}
          onClick={() => fileInputRef.current?.click()}
        >
          <TbPhotoScan aria-hidden size={16} />
          {t('printCheck.cost.ocr')}
        </Button>
        {ocrState.kind === 'success' ? (
          <div className="print-check-inline-status success">{t('printCheck.cost.ocrSuccess')}</div>
        ) : ocrState.kind === 'error' ? (
          <div className="print-check-inline-status error">{t('printCheck.cost.ocrError')}</div>
        ) : null}
      </section>

      <section className="print-check-section">
        <div className="print-check-section__heading">
          <Text variant="caption" weight="semibold">
            {t('printCheck.cost.materialHeading')}
          </Text>
        </div>
        <div className="print-check-form-grid">
          <PrintCheckSelect
            label={t('printCheck.material')}
            value={materialId}
            options={Object.values(MATERIAL_PRESETS).map((material) => ({
              value: material.id,
              label: material.name,
            }))}
            onValueChange={(nextMaterialId: MaterialId) => {
              setMaterialId(nextMaterialId);
              setSpoolPrice(MATERIAL_PRESETS[nextMaterialId].defaultSpoolPrice);
            }}
            testId="print-check-cost-material-select"
          />
          <NumberField
            label={t('printCheck.cost.infill')}
            value={infillPercent}
            onChange={setInfillPercent}
            step={1}
            suffix="%"
          />
          <NumberField
            label={t('printCheck.cost.modelWeight')}
            value={inputMode === 'model' ? result.estimatedModelWeightG : modelWeightG}
            onChange={setModelWeightG}
            suffix="g"
            disabled={inputMode === 'model'}
          />
          <NumberField
            label={t('printCheck.cost.supportWeight')}
            value={supportWeightG}
            onChange={setSupportWeightG}
            suffix="g"
          />
          <NumberField
            label={t('printCheck.cost.purgeWeight')}
            value={purgeWeightG}
            onChange={setPurgeWeightG}
            suffix="g"
          />
          <NumberField
            label={t('printCheck.cost.otherWeight')}
            value={otherWeightG}
            onChange={setOtherWeightG}
            suffix="g"
          />
          <NumberField
            label={t('printCheck.cost.spoolPrice')}
            value={spoolPrice}
            onChange={setSpoolPrice}
            suffix="¥"
          />
          <NumberField
            label={t('printCheck.cost.spoolWeight')}
            value={spoolNetWeightG}
            onChange={setSpoolNetWeightG}
            step={50}
            suffix="g"
          />
        </div>
      </section>

      <section className="print-check-section">
        <div className="print-check-section__heading">
          <Text variant="caption" weight="semibold">
            {t('printCheck.cost.electricityHeading')}
          </Text>
        </div>
        <div className="print-check-form-grid">
          <NumberField
            label={t('printCheck.cost.printHours')}
            value={printHours}
            onChange={setPrintHours}
            suffix="h"
          />
          <NumberField
            label={t('printCheck.cost.averagePower')}
            value={averagePowerW}
            onChange={setAveragePowerW}
            step={10}
            suffix="W"
          />
          <NumberField
            label={t('printCheck.cost.electricityPrice')}
            value={electricityPrice}
            onChange={setElectricityPrice}
            suffix="¥/kWh"
          />
        </div>
      </section>

      <section className="print-check-cost-result">
        <div className="print-check-cost-result__eyebrow">
          <TbCalculator aria-hidden size={16} />
          {t('printCheck.cost.resultHeading')}
        </div>
        <strong>¥{result.totalCost.toFixed(2)}</strong>
        <div className="print-check-cost-breakdown">
          <span>{t('printCheck.cost.materialCost')}</span>
          <b>¥{result.materialCost.toFixed(2)}</b>
          <span>{t('printCheck.cost.electricityCost')}</span>
          <b>¥{result.electricityCost.toFixed(2)}</b>
          <span>{t('printCheck.cost.totalWeight')}</span>
          <b>{formatMetric(result.totalMaterialWeightG)} g</b>
        </div>
      </section>

      <p className="print-check-cost-note">{t('printCheck.cost.note')}</p>
    </div>
  );
}

export function PrintCheckPanel(props: PrintCheckPanelProps) {
  const { t } = useI18n();
  const [tab, setTab] = useState<PrintCheckTab>('analysis');
  const { onClose } = props;

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  return (
    <aside
      className="print-check-panel"
      aria-label={t('printCheck.title')}
      data-testid="print-check-panel"
    >
      <header className="print-check-panel__header">
        <div>
          <TbPrinter aria-hidden size={18} />
          <Text variant="body" weight="semibold">
            {t('printCheck.title')}
          </Text>
        </div>
        <IconButton
          size="sm"
          title={t('printCheck.close')}
          aria-label={t('printCheck.close')}
          onClick={props.onClose}
        >
          <TbX size={17} />
        </IconButton>
      </header>
      <div className="print-check-tabs" role="tablist" aria-label={t('printCheck.title')}>
        <Button
          type="button"
          size="sm"
          variant={tab === 'analysis' ? 'primary' : 'ghost'}
          role="tab"
          aria-selected={tab === 'analysis'}
          onClick={() => setTab('analysis')}
        >
          {t('printCheck.analysisTab')}
        </Button>
        <Button
          type="button"
          size="sm"
          variant={tab === 'cost' ? 'primary' : 'ghost'}
          role="tab"
          aria-selected={tab === 'cost'}
          onClick={() => setTab('cost')}
        >
          {t('printCheck.costTab')}
        </Button>
      </div>
      {tab === 'analysis' ? <AnalysisTab {...props} /> : <CostTab {...props} />}
    </aside>
  );
}
