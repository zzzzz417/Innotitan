import { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  TbActivity,
  TbCheck,
  TbDownload,
  TbFileDescription,
  TbPlayerPlay,
  TbTool,
  TbX,
} from 'react-icons/tb';
import { zipSync, strToU8 } from 'fflate';
import { useI18n } from '../i18n';
import { getPlatform } from '../platform';
import { useProductionMesh } from '../hooks/useProductionMesh';
import { useProductionDraft } from '../hooks/useProductionDraft';
import { planSimulationGrid, MAX_SIMULATION_TRIANGLES } from '../services/production/grid';
import {
  boundaryRegionAtPoint,
  resolveBoundaryRegion,
} from '../services/production/boundaryRegions';
import { SIMULATION_MATERIALS } from '../services/production/materials';
import { checkManufacturing } from '../services/production/manufacturing';
import {
  exportBomCsv,
  exportSectionDxf,
  exportSectionSvg,
  validateBom,
} from '../services/production/exports';
import type {
  Axis,
  BomRow,
  ManufacturingSettings,
  Process,
  SimulationInput,
  SimulationResult,
  Vec3,
} from '../services/production/types';
import type { LoadedPreviewModel } from './three-viewer/types';
import type { ProductionVisualization } from './ProductionResultOverlay';
import {
  Button,
  IconButton,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from './ui';
import { simulationMeshError } from '../services/production/prepareMesh';
import { exportDrawingPdf } from '../services/production/drawingImage';
import { ProductionDrawingPanel, type ProductionDrawingDocument } from './ProductionDrawingPanel';
import { ProductionBomPanel } from './ProductionBomPanel';
import { bomConfirmationKey } from '../services/production/bom';
import { drawingGeometryKey } from '../services/production/drawingBook';
import { AerodynamicsPanel } from './cae/AerodynamicsPanel';
import type { MeshRepairStatus } from './PrintCheckPanel';
import type { MeshRepairReport } from '../services/meshRepair';
import { SourceRepairPanel } from './cae/SourceRepairPanel';
import {
  readSourceRepairSession,
  rememberSourceRepairSession,
  type SourceRepairBaseline,
} from '../services/production/sourceRepair';
import './ProductionCheckPanel.css';
import { ModelingReviewPanel } from './ModelingReviewPanel';

type Tab = 'simulation' | 'manufacturing' | 'bom' | 'drawing' | 'modeling';
function Choice({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: Array<[string, string]>;
  onChange: (v: string) => void;
}) {
  const id = useId();
  return (
    <div className="production-field">
      <span id={id}>{label}</span>
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger size="sm" aria-labelledby={id}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {options.map(([v, l]) => (
            <SelectItem key={v} value={v}>
              {l}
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
  min,
  step = 1,
}: {
  label: string;
  value: number;
  onChange: (v: number) => void;
  min?: number;
  step?: number;
}) {
  return (
    <label className="production-field">
      <span>{label}</span>
      <Input
        type="number"
        value={Number.isFinite(value) ? value : ''}
        min={min}
        step={step}
        onChange={(e) => onChange(e.target.value === '' ? NaN : Number(e.target.value))}
      />
    </label>
  );
}
const metric = (n: number) =>
  Number.isFinite(n)
    ? new Intl.NumberFormat(undefined, { maximumSignificantDigits: 5 }).format(n)
    : '—';

interface ProductionCheckPanelProps {
  model: LoadedPreviewModel;
  storageKey: string | null;
  filePath?: string | null;
  active: boolean;
  onClose: () => void;
  onVisualization: (v: ProductionVisualization | null) => void;
  meshRepair?: {
    status: MeshRepairStatus;
    report: MeshRepairReport | null;
    error: string | null;
    repair: () => void;
    undo: () => void;
  };
}

export function ProductionCheckPanel(props: ProductionCheckPanelProps) {
  const { locale } = useI18n();
  const draftState = useProductionDraft(props.storageKey, locale === 'en');
  const [analysisType, setAnalysisType] = useState('structural');
  const [repairBaseline, setRepairBaseline] = useState<SourceRepairBaseline | null>(() =>
    readSourceRepairSession(props.storageKey)
  );
  return (
    <ProductionCheckContents
      key={props.model.version}
      {...props}
      draftState={draftState}
      analysisType={analysisType}
      setAnalysisType={setAnalysisType}
      repairBaseline={repairBaseline}
      setRepairBaseline={(value) => {
        rememberSourceRepairSession(props.storageKey, value);
        setRepairBaseline(value);
      }}
    />
  );
}

function ProductionCheckContents({
  model,
  storageKey,
  filePath,
  active,
  onClose,
  onVisualization,
  meshRepair,
  draftState,
  analysisType,
  setAnalysisType,
  repairBaseline,
  setRepairBaseline,
}: ProductionCheckPanelProps & {
  draftState: ReturnType<typeof useProductionDraft>;
  repairBaseline: SourceRepairBaseline | null;
  setRepairBaseline: (value: SourceRepairBaseline) => void;
  analysisType: string;
  setAnalysisType: (value: string) => void;
}) {
  const { locale } = useI18n();
  const text = (zh: string, en: string) => (locale === 'en' ? en : zh);
  const [tab, setTab] = useState<Tab>('simulation');
  const { draft, update, status: saveStatus, reset: resetDraft } = draftState;
  const {
    young,
    poisson,
    axis,
    fixedSide,
    force,
    fixedRegion,
    loadRegion,
    resolution,
    refinement,
    settings,
    rows,
    sectionAxis,
    sectionRatio,
    revision,
    drawing,
  } = draft;
  const [customMaterial, setCustomMaterial] = useState(false);
  const materialPreset = customMaterial
    ? undefined
    : SIMULATION_MATERIALS.find(
        (material) => material.young === young && material.poisson === poisson
      );
  const unsupportedPoisson = Number.isFinite(poisson) && (poisson < 0 || poisson >= 0.45);
  const setYoung = (v: number) => {
    setCustomMaterial(true);
    update('young', v);
  };
  const setPoisson = (v: number) => {
    setCustomMaterial(true);
    update('poisson', v);
  };
  const setAxis = (v: Axis) => update('axis', v);
  const setFixedSide = (v: 'min' | 'max') => update('fixedSide', v);
  const setForce = (v: Vec3 | ((previous: Vec3) => Vec3)) => update('force', v);
  const setResolution = (v: number) => update('resolution', v as 12 | 24 | 40);
  const setSettings = (v: ManufacturingSettings) => update('settings', v);
  const setRows = (v: BomRow[] | ((previous: BomRow[]) => BomRow[])) => update('rows', v);
  const setSectionAxis = (v: Axis) => update('sectionAxis', v);
  const setSectionRatio = (v: number) => update('sectionRatio', v);
  const setRevision = (v: string) => update('revision', v);
  const { snapshot, preparing, section, retry } = useProductionMesh(
    model,
    active,
    tab === 'drawing',
    sectionAxis,
    sectionRatio
  );
  const mesh = snapshot.mesh;
  const bomGeometryKey = useMemo(() => (mesh ? drawingGeometryKey(mesh) : null), [mesh]);
  const bomKey = bomGeometryKey ? bomConfirmationKey(rows, bomGeometryKey) : null;
  const bomConfirmed = !!bomKey && validateBom(rows) && draft.bomConfirmation?.key === bomKey;
  const [bodySelection, setBodySelection] = useState('all');
  const [pickTarget, setPickTarget] = useState<'fixed' | 'load' | 'refinement' | null>(null);
  const [showRefinement, setShowRefinement] = useState(true);
  useEffect(() => {
    const cancel = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPickTarget(null);
    };
    window.addEventListener('keydown', cancel);
    return () => window.removeEventListener('keydown', cancel);
  }, []);
  const simulationMesh =
    bodySelection === 'all' ? mesh : (snapshot.preparation?.bodies[Number(bodySelection)] ?? mesh);
  const meshProblem = useMemo(
    () => (simulationMesh ? simulationMeshError(simulationMesh) : null),
    [simulationMesh]
  );
  const [showMeshIssues, setShowMeshIssues] = useState(true);
  const issueEdges = bodySelection === 'all' ? snapshot.preparation?.issueEdges : undefined;
  const hasMeshIssues = !!(issueEdges?.open.length || issueEdges?.nonManifold.length);
  const grid = useMemo(() => {
    try {
      return simulationMesh
        ? planSimulationGrid(simulationMesh, resolution, refinement ?? undefined)
        : null;
    } catch {
      return null;
    }
  }, [simulationMesh, resolution, refinement]);
  const gridError = useMemo(() => {
    try {
      if (simulationMesh) planSimulationGrid(simulationMesh, resolution, refinement ?? undefined);
      return null;
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  }, [simulationMesh, resolution, refinement]);
  useEffect(() => setPickTarget(null), [bodySelection, analysisType, active, axis, fixedSide]);
  const boundaryPreview = useMemo(
    () =>
      simulationMesh
        ? {
            fixed: resolveBoundaryRegion(simulationMesh, axis, fixedSide, fixedRegion),
            load: resolveBoundaryRegion(
              simulationMesh,
              axis,
              fixedSide === 'min' ? 'max' : 'min',
              loadRegion
            ),
          }
        : null,
    [simulationMesh, axis, fixedSide, fixedRegion, loadRegion]
  );
  const [showBoundaryRegions, setShowBoundaryRegions] = useState(true);
  const hasLocalRegions = fixedRegion.mode === 'local' || loadRegion.mode === 'local';
  const tooManyTriangles =
    !!simulationMesh && simulationMesh.triangles.length / 3 > MAX_SIMULATION_TRIANGLES;
  const [drawingDocument, setDrawingDocument] = useState<ProductionDrawingDocument | null>(null);
  const [result, setResult] = useState<SimulationResult | null>(null),
    [progress, setProgress] = useState<number | null>(null);
  const [field, setField] = useState<'stress' | 'displacement'>('stress'),
    [scale, setScale] = useState(0);
  const [showMesh, setShowMesh] = useState(false);
  const [showOriginal, setShowOriginal] = useState(false);
  const [shaded, setShaded] = useState(true);
  const [retryResolution, setRetryResolution] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null),
    [exporting, setExporting] = useState(false);
  const resultElement = useRef<HTMLElement | null>(null);
  const bodyElement = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (bodyElement.current) bodyElement.current.scrollTop = 0;
  }, [tab]);
  const worker = useRef<Worker | null>(null),
    timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const checks = useMemo(() => (mesh ? checkManufacturing(mesh, settings) : []), [mesh, settings]);
  const suggestedScale =
    result && result.maxDisplacement > 0 && simulationMesh
      ? Number(
          Math.min(
            10000,
            Math.max(
              1,
              (Math.max(...simulationMesh.max.map((v, i) => v - simulationMesh.min[i])) * 0.05) /
                result.maxDisplacement
            )
          ).toPrecision(4)
        )
      : 1;
  const inputKey = JSON.stringify([
    simulationMesh?.version,
    young,
    poisson,
    axis,
    fixedSide,
    force,
    fixedRegion,
    loadRegion,
    resolution,
    refinement,
  ]);
  const inputKeyRef = useRef(inputKey);
  inputKeyRef.current = inputKey;
  const stop = () => {
    worker.current?.terminate();
    worker.current = null;
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };
  useEffect(() => {
    stop();
    setResult(null);
    setProgress(null);
    setError(null);
    setRetryResolution(null);
    return stop;
  }, [inputKey]);
  useEffect(() => {
    if (!active) {
      stop();
      setProgress(null);
    }
  }, [active]);
  useEffect(() => {
    if (result && active) resultElement.current?.scrollIntoView({ block: 'nearest' });
  }, [result, active]);
  useEffect(() => {
    if (analysisType === 'aerodynamics') return;
    onVisualization(
      active &&
        tab === 'simulation' &&
        simulationMesh &&
        (result ||
          bodySelection !== 'all' ||
          (hasLocalRegions && showBoundaryRegions) ||
          (hasMeshIssues && showMeshIssues) ||
          pickTarget ||
          (refinement && showRefinement))
        ? {
            result,
            mesh: simulationMesh,
            field,
            scale,
            showMesh,
            showOriginal,
            shaded,
            boundaryPreview: showBoundaryRegions ? boundaryPreview : null,
            issueEdges: showMeshIssues ? issueEdges : undefined,
            refinement: showRefinement ? refinement : null,
            pickTarget,
            onPick: (point: Vec3) => {
              if (pickTarget === 'refinement') {
                update('refinement', {
                  center: point,
                  radius:
                    refinement?.radius ??
                    Math.min(...simulationMesh.max.map((v, a) => v - simulationMesh.min[a])) / 5,
                });
              } else if (pickTarget) {
                const region = pickTarget === 'fixed' ? fixedRegion : loadRegion;
                update(
                  pickTarget === 'fixed' ? 'fixedRegion' : 'loadRegion',
                  boundaryRegionAtPoint(
                    simulationMesh,
                    axis,
                    pickTarget === 'fixed' ? fixedSide : fixedSide === 'min' ? 'max' : 'min',
                    point,
                    region.mode === 'local'
                      ? region.radius
                      : Math.min(...simulationMesh.max.map((v, a) => v - simulationMesh.min[a])) / 4
                  )
                );
              }
              setPickTarget(null);
            },
            version: model.version,
          }
        : null
    );
    return () => onVisualization(null);
  }, [
    active,
    tab,
    analysisType,
    result,
    simulationMesh,
    bodySelection,
    field,
    scale,
    showMesh,
    showOriginal,
    shaded,
    boundaryPreview,
    showBoundaryRegions,
    hasLocalRegions,
    hasMeshIssues,
    showMeshIssues,
    issueEdges,
    pickTarget,
    refinement,
    showRefinement,
    update,
    axis,
    fixedSide,
    fixedRegion,
    loadRegion,
    model.version,
    onVisualization,
  ]);

  const run = () => {
    if (!simulationMesh) return;
    stop();
    setResult(null);
    setError(null);
    setProgress(0);
    setRetryResolution(null);
    if (meshProblem) {
      setError(meshProblem);
      setProgress(null);
      return;
    }
    try {
      const current = new Worker(
        new URL('../services/production/simulation.worker.ts', import.meta.url),
        { type: 'module' }
      );
      worker.current = current;
      const key = inputKey;
      const fail = (message: string) => {
        if (worker.current !== current) return;
        stop();
        setProgress(null);
        setError(message);
      };
      timer.current = setTimeout(
        () =>
          fail(
            text(
              '计算超过 90 秒，请降低网格精度。',
              'Calculation exceeded 90 seconds; reduce mesh resolution.'
            )
          ),
        90000
      );
      current.onmessage = (
        event: MessageEvent<{
          type: string;
          progress: number;
          resolution: number;
          result: SimulationResult;
          error: string;
        }>
      ) => {
        if (worker.current !== current || inputKeyRef.current !== key) return;
        if (event.data.type === 'progress') setProgress(event.data.progress);
        if (event.data.type === 'retry') {
          setRetryResolution(event.data.resolution);
          setProgress(0);
        }
        if (event.data.type === 'error') fail(event.data.error);
        if (event.data.type === 'result') {
          setResult(event.data.result);
          setScale(0);
          setProgress(null);
          stop();
        }
      };
      current.onerror = (e) =>
        fail(e.message || text('浏览器求解器启动失败。', 'Browser solver failed to start.'));
      current.postMessage({
        mesh: simulationMesh,
        young,
        poisson,
        axis,
        fixedSide,
        force,
        fixedRegion,
        loadRegion,
        resolution,
        refinement: refinement ?? undefined,
      } satisfies SimulationInput);
    } catch (e) {
      stop();
      setProgress(null);
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  const exportFile = async (name: string, data: string | Uint8Array) => {
    setExporting(true);
    setError(null);
    try {
      await getPlatform().fileExport(typeof data === 'string' ? strToU8(data) : data, name, [
        { name, extensions: [name.split('.').pop()!] },
      ]);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setExporting(false);
    }
  };
  const svg = section.drawing
    ? exportSectionSvg(
        section.drawing,
        `INNOSTUDIO / ${revision}`,
        `${settings.material} | ${settings.tolerance} | ${settings.finish}`
      )
    : '';
  const pack = async () => {
    if (!section.drawing || !mesh || !validateBom(rows) || !drawingDocument || !revision.trim())
      return;
    setExporting(true);
    setError(null);
    try {
      const payload = {
        schemaVersion: 2,
        createdAt: new Date().toISOString(),
        revision,
        model: {
          bounds: { min: mesh.min, max: mesh.max },
          volumeMm3: mesh.volume,
          positions: mesh.positions,
          triangles: mesh.triangles,
        },
        drawing: drawingDocument.options,
        drawingPages: drawingDocument.pages.map(({ id, options }) => ({ id, options })),
        preparation: snapshot.preparation?.report,
        manufacturing: settings,
        findings: checks,
        bom: rows,
        bomConfirmation: bomConfirmed ? draft.bomConfirmation : null,
        section: { axis: sectionAxis, offset: section.drawing.offset },
        simulation: result
          ? {
              selectedBody: bodySelection,
              sourceMesh: simulationMesh,
              settings: {
                young,
                poisson,
                axis,
                fixedSide,
                force,
                fixedRegion,
                loadRegion,
                resolution,
                refinement,
              },
              result,
            }
          : null,
        units: { length: 'mm', force: 'N', stress: 'MPa' },
        status: 'review-required',
      };
      const data = zipSync({
        'BOM.csv': strToU8(exportBomCsv(rows)),
        'section.dxf': strToU8(exportSectionDxf(section.drawing)),
        'section.svg': strToU8(svg),
        'drawing.svg': strToU8(drawingDocument.svg),
        'drawing.pdf': await exportDrawingPdf(drawingDocument.pages.map((page) => page.svg)),
        ...Object.fromEntries(
          drawingDocument.pages.map((page, i) => [
            `drawings/${String(i + 1).padStart(3, '0')}-${page.id}.svg`,
            strToU8(page.svg),
          ])
        ),
        'manifest.json': strToU8(JSON.stringify(payload, null, 2)),
        'README.txt': strToU8(
          'Production review package / 生产对接审核包\nUnits: mm, N, MPa.\nBOM confirmation status is recorded in manifest.json. Unconfirmed materials are omitted from drawings. Row weights are total kg; blanks are unknown and AI estimates need review. DXF is a real planar section, 1:1, without kerf compensation; NOT a sheet-metal unfold. drawing.svg is the first A3 sheet; drawings/ contains all vector sheets and drawing.pdf contains the entire A3 book at 300 dpi. Assembly and isolated part sheets are separate. BOM mappings and supplemental machining/fit notes are user-authored. section.svg is the planar section. Automatic dimensions use nominal mesh measurements and complete axis-aligned cylindrical wall fits, including hole centres and verified regular patterns. Threads, fits and tolerances require authored specifications. The selected simulation body is recorded separately from the full model. Material, tolerance and process requirements need manufacturing review. Browser simulation uses voxel geometry and linear tetrahedra, homogeneous isotropic small-strain elasticity; no contact, fatigue, buckling or printed infill. Review mesh convergence and singular stress peaks. This package does not authorize machine operation.\nBOM 确认状态见 manifest.json；未确认材料不写入图纸。重量为行总重 kg，空白为待确认，AI 估算需核验；DXF 为真实截面，不是折弯展开；工厂审核材料、公差与工艺后使用。工程图含多视图及剖面；PDF 为 A3、300 dpi。清理与选定受力实体均记录在清单中。'
        ),
      });
      await exportFile('production-review.zip', data);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setExporting(false);
    }
  };
  const tabs: Array<[Tab, string, typeof TbActivity]> = [
    ['modeling', text('模型报告', 'Model report'), TbCheck],
    ['simulation', text('CAE 仿真', 'CAE Simulation'), TbActivity],
    ['manufacturing', text('工艺检查', 'Manufacturing'), TbTool],
    ['bom', 'BOM', TbFileDescription],
    ['drawing', text('2D 图纸', '2D drawing'), TbDownload],
  ];
  const meshRepairControls =
    meshRepair &&
    (snapshot.error ||
      (mesh && (!mesh.closed || !!mesh.topologyIssues?.orientationConflicts)) ||
      meshRepair.report ||
      meshRepair.error) ? (
      <section className="production-section" data-testid="production-mesh-repair">
        <h3>{text('模型网格修复', 'Model mesh repair')}</h3>
        <p className="production-hint">
          {text(
            '尝试清理异常面、微小接缝和面朝向，并修补有限的小平面缺口。修改预览网格，可撤销；OpenSCAD 源码不变，重新渲染会恢复源模型。修复后将重新检查，仍可能需要修改源码。',
            'Clean invalid faces, small seams and face orientation, and patch limited small planar gaps. Changes affect the preview mesh and can be undone. OpenSCAD source stays unchanged; rendering restores the source model. The repaired mesh is checked again and may still need source edits.'
          )}
        </p>
        <div className="production-actions">
          <Button
            variant="secondary"
            disabled={meshRepair.status === 'repairing' || !!meshRepair.report}
            onClick={() => {
              stop();
              setProgress(null);
              meshRepair.repair();
            }}
            data-testid="production-repair-mesh"
          >
            {meshRepair.status === 'repairing'
              ? text('正在修复…', 'Repairing…')
              : text('尝试修复网格', 'Try mesh repair')}
          </Button>
          {meshRepair.report ? (
            <Button
              variant="secondary"
              onClick={meshRepair.undo}
              data-testid="production-undo-repair"
            >
              {text('撤销网格修复', 'Undo mesh repair')}
            </Button>
          ) : null}
        </div>
        {meshRepair.report ? (
          <p role="status" className="production-hint">
            {text(
              `已应用修复 · 补洞 ${meshRepair.report.filledHoleCount} 处；开边 ${meshRepair.report.before.boundaryEdgeCount} → ${meshRepair.report.after.boundaryEdgeCount}。请核对形状、分析对象和固定/受力区域后重新求解。`,
              `Repair applied · ${meshRepair.report.filledHoleCount} gaps patched; open edges ${meshRepair.report.before.boundaryEdgeCount} → ${meshRepair.report.after.boundaryEdgeCount}. Review the shape, analysis body and support/load regions before solving again.`
            )}
          </p>
        ) : null}
        {meshRepair.error ? (
          <p role="alert" className="production-error">
            {meshRepair.error}
          </p>
        ) : null}
      </section>
    ) : null;

  return (
    <aside
      className="production-panel"
      style={{ display: active ? undefined : 'none' }}
      aria-hidden={!active}
      data-testid="production-check-panel"
      aria-label={text('生成检查', 'Production check')}
    >
      <header className="production-header">
        <div>
          <TbTool size={18} />
          <strong>{text('生成检查', 'Production check')}</strong>
          <span className="production-local">{text('本地计算', 'On device')}</span>
        </div>
        <IconButton onClick={onClose} title={text('关闭生成检查', 'Close production check')}>
          <TbX size={17} />
        </IconButton>
      </header>
      <div className="production-draft-status" role="status">
        {saveStatus === 'error'
          ? text(
              '本机保存失败，请检查存储空间或缩短资料内容；可先导出审核包。',
              'Local save failed. Check storage space or shorten the draft; export a review package to keep your work.'
            )
          : storageKey
            ? text(
                '审核资料按模型文件保存在本机；修改几何后请重新审核并运行仿真。',
                'Review data is saved on this device per model file. Recheck it and rerun simulation after geometry changes.'
              )
            : text(
                '当前预览没有可保存的文件标识，资料仅在本次预览中保留。',
                'This preview has no saved file identity; review data is temporary.'
              )}
      </div>
      <div
        className="production-tabs"
        role="tablist"
        aria-label={text('生成检查功能', 'Production tools')}
      >
        {tabs.map(([id, label, Icon]) => (
          <Button
            key={id}
            type="button"
            role="tab"
            variant={tab === id ? 'primary' : 'ghost'}
            tabIndex={tab === id ? 0 : -1}
            onKeyDown={(event) => {
              if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
              event.preventDefault();
              const index = tabs.findIndex(([key]) => key === id);
              const next =
                event.key === 'Home'
                  ? 0
                  : event.key === 'End'
                    ? tabs.length - 1
                    : (index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
              setTab(tabs[next][0]);
              document.getElementById(`production-tab-${tabs[next][0]}`)?.focus();
            }}
            id={`production-tab-${id}`}
            aria-selected={tab === id}
            aria-controls={`production-panel-${id}`}
            onClick={() => {
              setTab(id);
              setError(null);
            }}
          >
            <Icon size={16} />
            <span>{label}</span>
          </Button>
        ))}
      </div>
      <div
        ref={bodyElement}
        className="production-body"
        role="tabpanel"
        id={`production-panel-${tab}`}
        aria-labelledby={`production-tab-${tab}`}
      >
        {preparing ? (
          <p role="status" data-testid="production-preparing" className="production-hint">
            {text('正在后台准备网格…', 'Preparing mesh in the background…')}
          </p>
        ) : null}
        {snapshot.error ? (
          <div>
            <p role="alert" className="production-error">
              {snapshot.error}
            </p>
            <Button onClick={retry}>{text('重试', 'Retry')}</Button>
          </div>
        ) : null}
        {mesh ? (
          <div className="production-summary">
            <span>{text('当前模型 · mm', 'Current model · mm')}</span>
            <strong>{mesh.max.map((v, i) => metric(v - mesh.min[i])).join(' × ')}</strong>
            <small>
              {metric(mesh.volume / 1000)} cm³ · {metric(mesh.triangles.length / 3)}{' '}
              {text('三角面', 'triangles')}
            </small>
          </div>
        ) : null}
        {tab === 'modeling' && storageKey && filePath ? (
          <ModelingReviewPanel
            key={storageKey}
            storageKey={storageKey}
            filePath={filePath}
            exportFile={exportFile}
          />
        ) : null}
        {tab === 'simulation' ? (
          <section
            className="production-section production-analysis-type"
            data-testid="production-analysis-type"
          >
            <Choice
              label={text('仿真项目', 'Analysis type')}
              value={analysisType}
              options={[
                ['structural', text('受力仿真', 'Structural simulation')],
                ['aerodynamics', text('空气动力学 · 实验性', 'Aerodynamics · experimental')],
              ]}
              onChange={(value) => {
                stop();
                setProgress(null);
                setAnalysisType(value);
              }}
            />
          </section>
        ) : null}
        {tab === 'simulation' && analysisType === 'aerodynamics' ? meshRepairControls : null}
        {active &&
        tab === 'simulation' &&
        analysisType === 'aerodynamics' &&
        mesh &&
        snapshot.preparation ? (
          <AerodynamicsPanel
            key={`${storageKey}:${model.version}`}
            mesh={mesh}
            bodies={snapshot.preparation.bodies}
            storageKey={storageKey}
            version={model.version}
            onVisualization={onVisualization}
          />
        ) : null}
        {tab === 'simulation' && analysisType === 'structural' ? (
          <>
            {snapshot.preparation ? (
              <section className="production-section">
                <h3>{text('网格检查', 'Mesh checks')}</h3>
                <p
                  className={meshProblem ? 'production-note' : 'production-hint'}
                  role="status"
                  data-testid="production-mesh-preflight"
                >
                  {meshProblem
                    ? text('求解前需要处理', 'Action needed before solving')
                    : text('表面拓扑检查通过', 'Surface topology checks passed')}
                  {meshProblem ? (
                    <>
                      <br />
                      {locale === 'en'
                        ? meshProblem.split(' / ')[0]
                        : meshProblem.split(' / ')[1] || meshProblem}
                    </>
                  ) : (
                    <>
                      <br />
                      {text(
                        '体网格连通性和固定/受力区域将在求解时继续检查。',
                        'Volume mesh connectivity and support/load regions are checked when solving.'
                      )}
                    </>
                  )}
                </p>
                {hasMeshIssues ? (
                  <>
                    <Button
                      variant="secondary"
                      aria-pressed={showMeshIssues}
                      onClick={() => setShowMeshIssues(!showMeshIssues)}
                    >
                      {text('显示错误边', 'Show problem edges')}
                    </Button>
                    <p className="production-hint">
                      {text(
                        '红色：开边；橙色：非流形边。请旋转模型检查缺口或零厚度连接。',
                        'Red: open edges. Orange: non-manifold edges. Rotate the model to inspect gaps or zero-thickness connections.'
                      )}
                      {issueEdges?.truncated
                        ? text(
                            ' 每类最多显示 2,000 条，统计包含全部错误。',
                            ' Showing up to 2,000 edges per category; counts include all issues.'
                          )
                        : ''}
                    </p>
                  </>
                ) : null}
                <p className="production-hint">
                  {text(
                    `自动清理分析副本：合并 ${snapshot.preparation.report.weldedVertices} 个微小接缝顶点，移除 ${snapshot.preparation.report.removedFaces} 个重复/退化面，调整 ${snapshot.preparation.report.reorientedFaces} 个面朝向。原模型未改变。`,
                    `Analysis copy: welded ${snapshot.preparation.report.weldedVertices} seam vertices, removed ${snapshot.preparation.report.removedFaces} duplicate/degenerate faces, reoriented ${snapshot.preparation.report.reorientedFaces} faces. Source model is unchanged.`
                  )}
                </p>
                <p className="production-hint">
                  {text(
                    `独立实体 ${mesh?.solidCount ?? 0} · 内腔边界 ${snapshot.preparation.report.cavityShells} · 开边 ${snapshot.preparation.report.openEdges} · 非流形边 ${snapshot.preparation.report.nonManifoldEdges}`,
                    `Solids ${mesh?.solidCount ?? 0} · Cavity shells ${snapshot.preparation.report.cavityShells} · Open edges ${snapshot.preparation.report.openEdges} · Non-manifold edges ${snapshot.preparation.report.nonManifoldEdges}`
                  )}
                </p>
                {snapshot.preparation.bodies.length > 0 &&
                ((mesh?.solidCount ?? 0) > 1 || !mesh?.closed) ? (
                  <Choice
                    label={text('受力分析对象', 'Simulation body')}
                    value={bodySelection}
                    options={[
                      [
                        'all',
                        text('整个模型（需要单一实体）', 'Entire model (single solid required)'),
                      ],
                      ...snapshot.preparation.bodies.map(
                        (b, i) =>
                          [
                            String(i),
                            `${text('实体', 'Body')} ${i + 1} · ${b.max.map((v, j) => metric(v - b.min[j])).join(' × ')} mm`,
                          ] as [string, string]
                      ),
                    ]}
                    onChange={setBodySelection}
                  />
                ) : null}
                {bodySelection !== 'all' && simulationMesh ? (
                  <p className="production-note" data-testid="production-selected-body">
                    {text(
                      `正在单独预览实体 ${Number(bodySelection) + 1}；仅对此零件施加载荷和约束，其他零件不参与计算。`,
                      `Isolating body ${Number(bodySelection) + 1}; loads and supports apply only to this body. Other parts are excluded.`
                    )}
                  </p>
                ) : (mesh?.solidCount ?? 0) > 1 ? (
                  <p className="production-note">
                    {text(
                      '请先在上方选择一个受力分析对象；装配接触暂不支持。',
                      'Select a simulation body above; assembly contact is not supported.'
                    )}
                  </p>
                ) : null}
              </section>
            ) : null}

            {meshRepairControls}
            <SourceRepairPanel
              mesh={simulationMesh}
              preparation={bodySelection === 'all' ? snapshot.preparation : null}
              error={meshProblem || error || snapshot.error}
              preparing={preparing}
              filePath={filePath}
              version={model.version}
              baseline={repairBaseline}
              onBaseline={setRepairBaseline}
            />
            <p className="production-note">
              {text(
                '单实体静载 · 均质线弹性。网格近似分析用于比较设计，不包含打印填充、接触或屈曲。',
                'Single-solid static loading, homogeneous linear elasticity. Approximate mesh analysis for design comparison; excludes printed infill, contact and buckling.'
              )}
            </p>
            <section className="production-section">
              <h3>{text('材料参数', 'Material properties')}</h3>
              <Choice
                label={text('常见材料', 'Common material')}
                value={materialPreset?.id ?? 'custom'}
                options={[
                  ['custom', text('自定义参数', 'Custom parameters')],
                  ...SIMULATION_MATERIALS.map((material): [string, string] => [
                    material.id,
                    text(material.zh, material.en),
                  ]),
                ]}
                onChange={(id) => {
                  const material = SIMULATION_MATERIALS.find((item) => item.id === id);
                  setCustomMaterial(!material);
                  if (material) {
                    update('young', material.young);
                    update('poisson', material.poisson);
                  }
                }}
              />
              <p className="production-hint">
                {text(
                  '预设为室温下的近似试算值，可继续修改。3D 打印结果受品牌、填充率和打印方向影响，请按材料数据表或实测值调整。',
                  'Presets are approximate room-temperature trial values and remain editable. Printed properties depend on brand, infill and orientation; use your datasheet or measured values.'
                )}
              </p>
              <div className="production-grid">
                <NumberField
                  label={text('弹性模量 E · MPa', 'Young’s modulus E · MPa')}
                  value={young}
                  min={1}
                  onChange={setYoung}
                />
                <NumberField
                  label={text('泊松比 ν', 'Poisson ratio ν')}
                  value={poisson}
                  min={0}
                  step={0.01}
                  onChange={setPoisson}
                />
              </div>
              {unsupportedPoisson ? (
                <p
                  className="production-note"
                  role="status"
                  data-testid="production-material-limit"
                >
                  {text(
                    '当前求解器要求 0 ≤ ν < 0.45。TPU 等近不可压缩柔性材料需要专用材料模型，当前预设仅供参数参考，暂不能运行仿真。',
                    'This solver requires 0 ≤ ν < 0.45. Nearly incompressible flexible materials such as TPU need a dedicated material model; this preset is reference-only and cannot be solved here.'
                  )}
                </p>
              ) : null}
            </section>
            <section className="production-section">
              <h3>{text('固定与受力', 'Support and loading')}</h3>
              <div className="production-actions">
                {(['fixed', 'load'] as const).map((target) => (
                  <Button
                    key={target}
                    variant="secondary"
                    disabled={!simulationMesh || !!meshProblem}
                    aria-pressed={pickTarget === target}
                    onClick={() => {
                      stop();
                      setProgress(null);
                      setResult(null);
                      setPickTarget(pickTarget === target ? null : target);
                    }}
                  >
                    {target === 'fixed'
                      ? text('点选固定面', 'Pick support face')
                      : text('点选受力面', 'Pick load face')}
                  </Button>
                ))}
              </div>
              <p className="production-hint">
                {text(
                  '点击模型表面以定位局部选区，随后可调半径和 XYZ 偏移。选取点击处周围的表面区域，不会自动选中整个曲面。',
                  'Click a surface to position a local patch, then adjust its radius and XYZ offsets. The patch covers the area around the click, not the entire curved face.'
                )}
              </p>
              {pickTarget ? (
                <p role="status" className="production-note">
                  {text(
                    '请点击模型表面；拖动仍可旋转。Esc 取消。',
                    'Click the model surface; drag to rotate. Esc cancels.'
                  )}
                  <Button variant="secondary" onClick={() => setPickTarget(null)}>
                    {text('取消点选', 'Cancel picking')}
                  </Button>
                </p>
              ) : null}
              <div className="production-grid">
                <Choice
                  label={text('端面轴向', 'End-face axis')}
                  value={String(axis)}
                  options={[
                    ['0', 'X'],
                    ['1', 'Y'],
                    ['2', 'Z'],
                  ]}
                  onChange={(v) => setAxis(Number(v) as Axis)}
                />
                <Choice
                  label={text('固定端', 'Fixed end')}
                  value={fixedSide}
                  options={[
                    ['min', `${'XYZ'[axis]}−`],
                    ['max', `${'XYZ'[axis]}+`],
                  ]}
                  onChange={(v) => setFixedSide(v as 'min' | 'max')}
                />
              </div>
              <p className="production-hint">
                {text(
                  '固定区以固定端面中心为原点，受力区以对面端面中心为原点。局部选区的 XYZ 偏移单位为 mm；仅作用于球形选区内的外表面网格。',
                  'Offsets are measured in mm from the support end center and opposite load end center. Local spherical regions select exterior mesh faces only.'
                )}
              </p>
              {(['fixedRegion', 'loadRegion'] as const).map((key) => {
                const region = draft[key],
                  isFixed = key === 'fixedRegion';
                const label = isFixed
                  ? text('固定区域', 'Support region')
                  : text('受力区域', 'Load region');
                return (
                  <fieldset
                    key={key}
                    className="production-boundary-region"
                    data-kind={isFixed ? 'fixed' : 'load'}
                  >
                    <legend>{label}</legend>
                    <Choice
                      label={text('作用范围', 'Selection') + ' · ' + label}
                      value={region.mode}
                      options={[
                        ['end', text('整个端面', 'Entire end face')],
                        ['local', text('局部选区 · XYZ 偏移', 'Local patch · XYZ offset')],
                      ]}
                      onChange={(mode) => update(key, { ...region, mode: mode as 'end' | 'local' })}
                    />
                    {region.mode === 'local' ? (
                      <>
                        <div className="production-grid production-grid--three">
                          {region.offset.map((value, i) => (
                            <NumberField
                              key={i}
                              label={`${label} ${'XYZ'[i]} ${text('偏移 · mm', 'offset · mm')}`}
                              value={value}
                              step={0.1}
                              onChange={(n) =>
                                update(key, {
                                  ...region,
                                  offset: region.offset.map((v, j) => (i === j ? n : v)) as Vec3,
                                })
                              }
                            />
                          ))}
                        </div>
                        <NumberField
                          label={`${label} ${text('半径 · mm', 'radius · mm')}`}
                          value={region.radius}
                          min={0.01}
                          step={0.1}
                          onChange={(radius) => update(key, { ...region, radius })}
                        />
                        <Button
                          variant="ghost"
                          onClick={() => update(key, { ...region, offset: [0, 0, 0] })}
                        >
                          {text('偏移归零', 'Reset offsets')} · {label}
                        </Button>
                      </>
                    ) : null}
                  </fieldset>
                );
              })}
              {hasLocalRegions ? (
                <>
                  <Button
                    variant="secondary"
                    aria-pressed={showBoundaryRegions}
                    onClick={() => setShowBoundaryRegions(!showBoundaryRegions)}
                  >
                    {text('显示选区位置', 'Show boundary regions')}
                  </Button>
                  <p className="production-hint">
                    {text(
                      '蓝色为固定区，橙色为受力区。球体仅标示选择范围；分析表面按三角面中心选取，实际面积以求解结果为准。',
                      'Blue: support. Orange: load. Spheres indicate selection bounds; analysis faces are selected by centroid. Solved areas reflect the actual mesh.'
                    )}
                  </p>
                </>
              ) : null}
              <p className="production-hint">
                {text(
                  '下方为均布在受力选区上的总力分量（N），与位置偏移（mm）分别设置。',
                  'Total force components below (N) are distributed over the selected load patch; position offsets use mm.'
                )}
              </p>
              <div className="production-grid production-grid--three">
                {force.map((v, i) => (
                  <NumberField
                    key={i}
                    label={`F${'XYZ'[i]} · N`}
                    value={v}
                    onChange={(n) => setForce((f) => f.map((x, j) => (j === i ? n : x)) as Vec3)}
                  />
                ))}
              </div>
            </section>
            <section className="production-section">
              <h3>{text('局部网格加密', 'Local mesh refinement')}</h3>
              <Button
                variant="secondary"
                aria-pressed={!!refinement}
                disabled={!simulationMesh}
                onClick={() => {
                  if (refinement) {
                    update('refinement', null);
                    setPickTarget(null);
                  } else if (simulationMesh) {
                    update('refinement', {
                      center: simulationMesh.min.map(
                        (v, a) => (v + simulationMesh.max[a]) / 2
                      ) as Vec3,
                      radius:
                        Math.min(...simulationMesh.max.map((v, a) => v - simulationMesh.min[a])) /
                        5,
                    });
                    setResolution(12);
                  }
                }}
              >
                {text('启用局部加密', 'Enable local refinement')}
              </Button>
              {refinement ? (
                <>
                  <p className="production-hint">
                    {text(
                      '紫色区域内单元边长减半。为保持单元连续，加密网格线会沿 XYZ 方向延伸；总预算仍为 8,000 格。基础精度可单独调整。',
                      'Cells in the purple region have half the base edge length. Grid lines extend along XYZ to keep elements conforming; the total budget remains 8,000 cells. Adjust base resolution separately.'
                    )}
                  </p>
                  <Button
                    variant="secondary"
                    aria-pressed={pickTarget === 'refinement'}
                    onClick={() => {
                      stop();
                      setProgress(null);
                      setResult(null);
                      setPickTarget(pickTarget === 'refinement' ? null : 'refinement');
                    }}
                  >
                    {text('点选加密位置', 'Pick refinement location')}
                  </Button>
                  <div className="production-grid production-grid--three">
                    {refinement.center.map((v, a) => (
                      <NumberField
                        key={a}
                        label={`${text('加密中心', 'Refinement center')} ${'XYZ'[a]} · mm`}
                        value={v}
                        onChange={(n) =>
                          update('refinement', {
                            ...refinement,
                            center: refinement.center.map((x, j) => (j === a ? n : x)) as Vec3,
                          })
                        }
                      />
                    ))}
                  </div>
                  <NumberField
                    label={text('加密区域半宽 · mm', 'Refinement half-width · mm')}
                    value={refinement.radius}
                    min={0.001}
                    step={0.5}
                    onChange={(radius) => update('refinement', { ...refinement, radius })}
                  />
                  <Button
                    variant="secondary"
                    aria-pressed={showRefinement}
                    onClick={() => setShowRefinement(!showRefinement)}
                  >
                    {text('显示加密范围', 'Show refinement region')}
                  </Button>
                </>
              ) : null}
              <Choice
                label={text('体网格精度', 'Volume mesh resolution')}
                value={String(resolution)}
                options={[
                  ['12', text('快速 · 12', 'Quick · 12')],
                  ['24', text('标准 · 24', 'Standard · 24')],
                  ['40', text('精细 · 40', 'Fine · 40')],
                ]}
                onChange={(v) => setResolution(Number(v))}
              />
              <p className="production-hint">
                {text(
                  refinement
                    ? '局部加密保持当前区域和基础精度；若连接仍未解析，请移动或扩大区域，或调整基础精度。'
                    : '细小连接或体积偏差未通过时自动加密，并尝试按实体单元分配预算：空白区域仅扫描，不占有限元单元。',
                  refinement
                    ? 'Local refinement keeps the selected region and base resolution. Move or enlarge the region, or adjust base resolution if connections remain unresolved.'
                    : 'Unresolved connections or volume errors retry finer grids, then a solid-cell budget: empty space is scanned without allocating finite elements.'
                )}
              </p>
              {grid ? (
                <p className="production-hint" data-testid="production-grid-plan">
                  {text('初始网格', 'Planned grid')}: {grid.counts.join(' × ')} ·{' '}
                  {grid.cells.toLocaleString()} / 8,000 {text('格', 'cells')}
                  <br />
                  {refinement
                    ? text('平均单元尺寸', 'Average cell size')
                    : text('单元尺寸', 'Cell size')}
                  : {grid.cellSize.map(metric).join(' × ')} mm
                </p>
              ) : null}
              {refinement && grid ? (
                <p className="production-hint" data-testid="production-refined-cell-size">
                  {text('最小单元尺寸', 'Minimum cell size')}:{' '}
                  {grid.minCellSize.map(metric).join(' × ')} mm
                </p>
              ) : null}
              {gridError ? (
                <p role="alert" className="production-error">
                  {gridError}
                </p>
              ) : null}
              {grid?.capped ? (
                <p className="production-note">
                  {text(
                    '初始网格受 8,000 格限制，提高档位可能仍得到相同网格。连接未解析时将尝试实体预算加密；最终尺寸见求解结果。',
                    'The initial grid is capped at 8,000 cells. Higher settings may produce the same grid. Unresolved connections can trigger solid-cell refinement; see the result for final cell sizes.'
                  )}
                </p>
              ) : null}
              {tooManyTriangles ? (
                <p role="alert" className="production-error">
                  {text(
                    '模型超过 10 万三角面，请简化后再分析。',
                    'Model exceeds 100,000 triangles. Simplify it before simulation.'
                  )}
                </p>
              ) : null}
              <div className="production-actions">
                <Button
                  onClick={run}
                  disabled={
                    !simulationMesh ||
                    !!meshProblem ||
                    !!gridError ||
                    tooManyTriangles ||
                    unsupportedPoisson ||
                    progress !== null ||
                    meshRepair?.status === 'repairing'
                  }
                  data-testid="production-run-simulation"
                >
                  <TbPlayerPlay />
                  {text('开始仿真', 'Run simulation')}
                </Button>
                {progress !== null ? (
                  <Button
                    variant="secondary"
                    onClick={() => {
                      stop();
                      setProgress(null);
                    }}
                  >
                    {text('取消', 'Cancel')}
                  </Button>
                ) : null}
              </div>
              {progress !== null ? (
                <div role="status" className="production-progress">
                  <progress max={100} value={progress} />
                  <span>
                    {text('后台 GPU 求解中', 'Background GPU solving')} · {Math.round(progress)}%
                  </span>
                  {retryResolution !== null ? (
                    <span>
                      {text(
                        `正在自动加密重试 · ${retryResolution}`,
                        `Retrying with finer mesh · ${retryResolution}`
                      )}
                    </span>
                  ) : null}
                </div>
              ) : null}
            </section>
            {result ? (
              <section
                ref={resultElement}
                className="production-section"
                data-testid="production-simulation-result"
              >
                <h3>
                  <TbCheck />
                  {text('已收敛', 'Converged')}
                </h3>
                {result.fixedCenter && result.loadCenter ? (
                  <p className="production-hint" data-testid="production-boundary-result">
                    {text('固定面积', 'Support area')}: {metric(result.fixedArea ?? 0)} mm² ·{' '}
                    {text('受力面积', 'Loaded area')}: {metric(result.loadedArea)} mm²
                    <br />
                    {text('固定区域实际中心', 'Resolved support center')}:{' '}
                    {result.fixedCenter.map(metric).join(', ')} mm
                    <br />
                    {text('受力区域实际中心', 'Resolved load center')}:{' '}
                    {result.loadCenter.map(metric).join(', ')} mm
                  </p>
                ) : null}
                <div className="production-metrics">
                  <div>
                    <span>{text('最大位移', 'Max displacement')}</span>
                    <strong>{metric(result.maxDisplacement)} mm</strong>
                  </div>
                  <div>
                    <span>{text('单元峰值应力', 'Peak element stress')}</span>
                    <strong>{metric(result.maxStress)} MPa</strong>
                  </div>
                </div>
                <Choice
                  label={text('云图', 'Contour field')}
                  value={field}
                  options={[
                    ['stress', text('等效应力 · 节点平均', 'von Mises · nodal average')],
                    ['displacement', text('位移大小', 'Displacement magnitude')],
                  ]}
                  onChange={(v) => setField(v as 'stress' | 'displacement')}
                />
                <Choice
                  label={text('显示方式', 'Contour appearance')}
                  value={shaded ? 'shaded' : 'flat'}
                  options={[
                    ['shaded', text('立体光照', 'Shaded')],
                    ['flat', text('无光照色标', 'Unlit colors')],
                  ]}
                  onChange={(v) => setShaded(v === 'shaded')}
                />
                <div className="production-actions">
                  <Button
                    variant="secondary"
                    aria-pressed={showMesh}
                    onClick={() => setShowMesh(!showMesh)}
                  >
                    {text('显示分析网格', 'Show analysis mesh')}
                  </Button>
                  <Button
                    variant="secondary"
                    aria-pressed={showOriginal}
                    onClick={() => setShowOriginal(!showOriginal)}
                  >
                    {text('叠加原始轮廓', 'Show original outline')}
                  </Button>
                </div>
                <div className="production-legend">
                  <span>0</span>
                  <i />
                  <span>
                    {metric(
                      field === 'stress' ? Math.max(...result.stress) : result.maxDisplacement
                    )}{' '}
                    {field === 'stress' ? 'MPa' : 'mm'}
                  </span>
                </div>
                <NumberField
                  label={text('变形显示放大倍数（0 = 原形）', 'Deformation scale (0 = undeformed)')}
                  value={scale}
                  min={0}
                  onChange={(v) =>
                    setScale(Number.isFinite(v) ? Math.max(0, Math.min(10000, v)) : 0)
                  }
                />
                <div className="production-actions">
                  <Button variant="secondary" onClick={() => setScale(1)}>
                    {text('真实比例 · 1×', 'True scale · 1×')}
                  </Button>
                  <Button variant="secondary" onClick={() => setScale(suggestedScale)}>
                    {text('自动放大变形', 'Auto-scale deformation')}
                  </Button>
                </div>
                <p className="production-hint">
                  {text(
                    '光照和变形放大仅用于观察，不改变计算精度；云图仍基于实际体素网格。',
                    'Lighting and deformation scale affect display only. Contours use the actual voxel analysis mesh.'
                  )}
                </p>
                {result.warnings.includes('mesh-auto-refined') ? (
                  <p className="production-note">
                    {text(
                      '已通过自动加密恢复求解。以下为最终实际网格，请继续比较精度验证结果。',
                      'Recovered with automatic mesh refinement. The final grid is reported below; compare resolutions to validate results.'
                    )}
                  </p>
                ) : null}
                {result.warnings.includes('mesh-sparse-refined') ? (
                  <p className="production-note" data-testid="production-solid-budget-report">
                    {text('已按实体单元预算加密', 'Recovered using solid-cell budget')}:{' '}
                    {result.elements / 6} / 8,000 {text('实体格', 'solid cells')} ·{' '}
                    {result.gridCounts.reduce((n, c) => n * c, 1).toLocaleString()}{' '}
                    {text('扫描格（含空白）', 'scanned cells (including empty space)')}。
                    {text(
                      '保留全部连通单元，未补接或删除区域。',
                      'All resolved cells retained; no regions joined or removed.'
                    )}
                  </p>
                ) : null}
                <p className="production-hint">
                  {result.elements} {text('四面体', 'tetrahedra')} ·{' '}
                  {text('体积偏差', 'Volume difference')} {(result.volumeError * 100).toFixed(2)}% ·{' '}
                  {text('残差', 'Residual')} {result.residual.toExponential(2)}
                </p>
                <p className="production-hint">
                  {text('实际网格 X/Y/Z', 'Actual grid X/Y/Z')}: {result.gridCounts.join(' × ')} ·{' '}
                  {refinement
                    ? text('平均单元尺寸', 'Average cell size')
                    : text('单元尺寸', 'Cell size')}
                  : {result.cellSize.map(metric).join(' × ')} mm
                  {refinement && result.minCellSize ? (
                    <>
                      <br />
                      {text('最小单元尺寸', 'Minimum cell size')}:{' '}
                      {result.minCellSize.map(metric).join(' × ')} mm
                    </>
                  ) : null}
                </p>
                {result.warnings.includes('mesh-budget-reached') ? (
                  <p className="production-note">
                    {text(
                      '已达到浏览器网格数量上限。提高精度选项可能仍得到相同网格；请比较实际网格尺寸，不能据此判定网格收敛。',
                      'Browser mesh budget reached. Higher resolution settings may produce the same grid; compare actual cell sizes before assessing mesh convergence.'
                    )}
                  </p>
                ) : null}
                <p className="production-note">
                  {text(
                    '体积接近不保证孔洞、薄壁或局部应力准确。请比较不同精度结果；固定边界和尖角的峰值可能不收敛。',
                    'Similar volume does not guarantee resolved holes, thin walls or local stresses. Compare mesh resolutions; peaks at clamps and sharp corners may not converge.'
                  )}
                </p>
                {result.warnings.includes('small-displacement-limit') ? (
                  <p className="production-error">
                    {text(
                      '变形已超过小变形筛选阈值，需要非线性分析。',
                      'Deformation exceeds the small-displacement screening threshold; nonlinear analysis is needed.'
                    )}
                  </p>
                ) : null}
              </section>
            ) : null}
          </>
        ) : null}
        {tab === 'manufacturing' ? (
          <>
            <section className="production-section">
              <Choice
                label={text('目标工艺', 'Target process')}
                value={settings.process}
                options={[
                  ['cnc', text('CNC 机加工', 'CNC machining')],
                  ['laser', text('激光切割', 'Laser cutting')],
                  ['bend', text('钣金折弯', 'Sheet-metal bending')],
                  ['weld', text('焊接装配', 'Welded assembly')],
                ]}
                onChange={(v) => setSettings({ ...settings, process: v as Process })}
              />
              {(
                [
                  ['material', text('材料牌号与状态', 'Material grade and condition')],
                  ['tolerance', text('公差与标准', 'Tolerances and standard')],
                  ['finish', text('表面处理 / 粗糙度', 'Finish / roughness')],
                ] as const
              ).map(([key, label]) => (
                <label className="production-field" key={key}>
                  <span>{label}</span>
                  <Input
                    value={settings[key]}
                    onChange={(e) => setSettings({ ...settings, [key]: e.target.value })}
                  />
                </label>
              ))}
              {settings.process === 'cnc' ? (
                <div className="production-grid production-grid--three">
                  {settings.stock.map((v, i) => (
                    <NumberField
                      key={i}
                      label={`${text('毛坯', 'Stock')} ${'XYZ'[i]} · mm`}
                      value={v}
                      min={0}
                      onChange={(n) =>
                        setSettings({
                          ...settings,
                          stock: settings.stock.map((x, j) => (i === j ? n : x)) as Vec3,
                        })
                      }
                    />
                  ))}
                </div>
              ) : null}
              {['laser', 'bend'].includes(settings.process) ? (
                <NumberField
                  label={text('板厚 · mm', 'Sheet thickness · mm')}
                  value={settings.thickness}
                  min={0}
                  step={0.1}
                  onChange={(thickness) => setSettings({ ...settings, thickness })}
                />
              ) : null}
            </section>
            <section className="production-section">
              <h3>{text('检查与待确认项', 'Checks and review items')}</h3>
              <p className="production-hint">
                {text(
                  '规则筛查，不代表工厂已批准生产。',
                  'Rule-based screening; not factory production approval.'
                )}
              </p>
              <ul className="production-findings">
                {checks.map((f) => (
                  <li key={f.id} data-status={f.status}>
                    <span>{f.status === 'pass' ? '✓' : f.status === 'error' ? '!' : '○'}</span>
                    {locale === 'en' ? f.en : f.zh}
                  </li>
                ))}
              </ul>
            </section>
          </>
        ) : null}
        {tab === 'bom' ? (
          <ProductionBomPanel
            rows={rows}
            onChange={setRows}
            mesh={mesh}
            settings={settings}
            filePath={filePath}
            active={active}
            exporting={exporting}
            confirmed={bomConfirmed}
            onConfirm={() => {
              if (!bomKey || !validateBom(rows)) return;
              update('bomConfirmation', { key: bomKey, confirmedAt: new Date().toISOString() });
              setTab('drawing');
            }}
            onExport={exportFile}
          />
        ) : null}
        {tab === 'drawing' ? (
          <>
            <section className="production-section">
              <h3>{text('截面图纸 · 1:1 DXF', 'Section drawing · 1:1 DXF')}</h3>
              <p className="production-note">
                {text(
                  '从当前几何切出真实轮廓，保留孔洞。用于截面对接审核，不是三视图或钣金展开。',
                  'Cut actual contours from the current geometry, preserving holes. For section review; not orthographic views or a sheet-metal unfold.'
                )}
              </p>
              <div className="production-grid">
                <Choice
                  label={text('截面法向', 'Section normal')}
                  value={String(sectionAxis)}
                  options={[
                    ['0', 'X / YZ'],
                    ['1', 'Y / XZ'],
                    ['2', 'Z / XY'],
                  ]}
                  onChange={(v) => setSectionAxis(Number(v) as Axis)}
                />
                <NumberField
                  label={text('截面位置 · %', 'Section position · %')}
                  value={sectionRatio * 100}
                  min={0.1}
                  step={0.1}
                  onChange={(v) => setSectionRatio(v / 100)}
                />
              </div>
              <label className="production-field">
                <span>{text('图纸版本', 'Drawing revision')}</span>
                <Input value={revision} onChange={(e) => setRevision(e.target.value)} />
              </label>
              {section.busy ? (
                <p role="status" className="production-hint">
                  {text('正在后台提取截面…', 'Extracting section in the background…')}
                </p>
              ) : null}
              {section.error ? (
                <div>
                  <p role="alert" className="production-error">
                    {section.error}
                  </p>
                  <Button onClick={retry}>{text('重试截面', 'Retry section')}</Button>
                </div>
              ) : null}
              <div className="production-actions">
                <Button
                  disabled={exporting || !section.drawing || !revision.trim()}
                  onClick={() =>
                    section.drawing &&
                    void exportFile('section.dxf', exportSectionDxf(section.drawing))
                  }
                >
                  <TbDownload />
                  DXF
                </Button>
              </div>
              <p className="production-hint">
                {text(
                  'DXF 保留 1:1 截面轮廓，不含切缝补偿；多视图图纸在下方导出。',
                  'DXF keeps the 1:1 section contours without kerf compensation. Export the multi-view drawing below.'
                )}
              </p>
            </section>
          </>
        ) : null}
        <ProductionDrawingPanel
          mesh={mesh}
          draft={drawing}
          onDraftChange={(v) => update('drawing', v)}
          active={tab === 'drawing' && active}
          bodies={snapshot.preparation?.bodies ?? []}
          rows={rows}
          bomConfirmed={bomConfirmed}
          onReviewBom={() => setTab('bom')}
          sectionAxis={sectionAxis}
          sectionRatio={sectionRatio}
          settings={settings}
          revision={revision}
          onDocument={setDrawingDocument}
          exportFile={exportFile}
        />
        {error ? (
          <p role="alert" className="production-error">
            {error}
          </p>
        ) : null}
      </div>
      {tab !== 'modeling' ? (
        <footer className="production-footer">
          <div className="production-actions">
            <Button
              variant="ghost"
              onClick={async () => {
                if (
                  await getPlatform().confirm(
                    text(
                      '清空此模型的本机审核资料并恢复默认参数？',
                      'Clear this model’s local review data and restore default parameters?'
                    )
                  )
                ) {
                  stop();
                  setResult(null);
                  setProgress(null);
                  setBodySelection('all');
                  resetDraft();
                }
              }}
            >
              {text('重置审核资料', 'Reset review data')}
            </Button>
            <Button
              disabled={
                exporting ||
                !section.drawing ||
                !validateBom(rows) ||
                !revision.trim() ||
                !drawingDocument
              }
              onClick={() => void pack()}
              data-testid="production-export-package"
            >
              <TbDownload />
              {text('导出生产审核包', 'Export review package')}
            </Button>
          </div>
          <small>
            {text('BOM · DXF · SVG · PDF · 检查记录', 'BOM · DXF · SVG · PDF · review records')}
          </small>
          {!drawingDocument ? (
            <small>
              {text(
                '先打开 2D 图纸完成生成，即可导出审核包。',
                'Open 2D drawing to generate the review package.'
              )}
            </small>
          ) : null}
        </footer>
      ) : null}
    </aside>
  );
}
