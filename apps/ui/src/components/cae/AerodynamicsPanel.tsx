import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { strToU8, zipSync } from 'fflate';
import { useI18n } from '../../i18n';
import {
  Button,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../ui';
import type { ProductionMesh, Vec3 } from '../../services/production/types';
import type { ProductionVisualization } from '../ProductionResultOverlay';
import {
  DEFAULT_AERO_SETTINGS,
  type AeroSettings,
  type AeroSample,
  type AeroEvent,
  type AeroGrid,
  type AeroMeshReport,
} from '../../services/cae/aero/types';
import { validSettings } from '../../services/cae/aero/grid';
import { planAeroGridWithRecovery } from '../../services/cae/aero/meshRecovery';
import { geometryIdentity, loadAeroResult, saveAeroResult } from '../../services/cae/aero/storage';
import { fieldRange } from '../../services/cae/aero/visualization';
import './AerodynamicsPanel.css';

function Choice({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: [string, string][];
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
          {options.map(([v, title]) => (
            <SelectItem key={v} value={v}>
              {title}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}
const format = (n: number) => (Number.isFinite(n) ? n.toPrecision(4) : '—');
export function AerodynamicsPanel({
  mesh,
  bodies,
  storageKey,
  version,
  onVisualization,
}: {
  mesh: ProductionMesh;
  bodies: ProductionMesh[];
  storageKey: string | null;
  version: string;
  onVisualization: (v: ProductionVisualization | null) => void;
}) {
  const { locale } = useI18n(),
    text = (zh: string, en: string) => (locale === 'en' ? en : zh);
  const key = storageKey ? `${storageKey}:aero-settings-v1` : null;
  const [settings, setSettings] = useState<AeroSettings>(() => {
    try {
      const saved = key && JSON.parse(localStorage.getItem(key) || 'null');
      if (validSettings(saved)) return saved;
    } catch {
      /* Keep defaults if the local draft is unavailable. */
    }
    return { ...DEFAULT_AERO_SETTINGS };
  });
  const [body, setBody] = useState('all');
  const meshes = useMemo(
    () => (body === 'all' ? (bodies.length ? bodies : [mesh]) : [bodies[Number(body)]]),
    [body, bodies, mesh]
  );
  const visibleMesh = body === 'all' ? mesh : meshes[0];
  const geometryKey = useMemo(() => geometryIdentity(meshes), [meshes]);
  const identity = `aero-exterior-v2:${storageKey}:${geometryKey}:${JSON.stringify(settings)}`;
  const plan = useMemo(() => {
    try {
      return { ...planAeroGridWithRecovery(meshes, settings), error: '' };
    } catch (e) {
      return {
        grid: null,
        resolution: settings.resolution,
        error: e instanceof Error ? e.message : String(e),
      };
    }
  }, [meshes, settings]);
  const [sampleState, setSampleState] = useState<{ identity: string; sample: AeroSample } | null>(
    null
  );
  const sample = sampleState?.identity === identity ? sampleState.sample : null;
  const [preparedState, setPreparedState] = useState<{
    identity: string;
    grid: AeroGrid;
    report: AeroMeshReport;
  } | null>(null);
  const prepared = preparedState?.identity === identity ? preparedState : null;
  const effectiveGrid = sample?.grid ?? prepared?.grid ?? plan.grid;
  const meshReport = sample?.meshReport ?? prepared?.report;
  const [failedBody, setFailedBody] = useState<number | null>(null);
  const setSample = (next: AeroSample | null) =>
    setSampleState(next ? { identity, sample: next } : null);
  const [status, setStatus] = useState(''),
    [error, setError] = useState('');
  const [running, setRunning] = useState(false),
    [paused, setPaused] = useState(false);
  const [field, setField] = useState<'velocity' | 'pressure'>('velocity');
  const range = useMemo(() => (sample ? fieldRange(sample, field) : [0, 0]), [sample, field]);
  const [focus, setFocus] = useState(0);
  const currentIdentity = useRef(identity);
  currentIdentity.current = identity;
  const [slice, setSlice] = useState(0.5),
    [streamlines, setStreamlines] = useState(true);
  const worker = useRef<Worker | null>(null),
    jobId = useRef('');
  const stop = () => {
    jobId.current = '';
    worker.current?.terminate();
    worker.current = null;
  };
  useEffect(() => {
    if (key && validSettings(settings))
      try {
        localStorage.setItem(key, JSON.stringify(settings));
      } catch {
        /* Computation does not depend on local storage. */
      }
  }, [key, settings]);
  useEffect(() => {
    stop();
    setRunning(false);
    setPaused(false);
    setSampleState(null);
    setPreparedState(null);
    setFailedBody(null);
    setError('');
    setStatus('');
    return stop;
  }, [identity]);
  useEffect(() => {
    const hide = () => {
      if (document.hidden && worker.current) {
        worker.current.postMessage({ type: 'pause', jobId: jobId.current });
        setPaused(true);
      }
    };
    document.addEventListener('visibilitychange', hide);
    return () => document.removeEventListener('visibilitychange', hide);
  }, []);
  useEffect(() => {
    onVisualization(
      effectiveGrid
        ? {
            kind: 'aerodynamics',
            mesh: visibleMesh,
            version,
            grid: effectiveGrid,
            sample,
            field,
            slice,
            streamlines,
            focus,
          }
        : null
    );
    return () => onVisualization(null);
  }, [
    effectiveGrid,
    visibleMesh,
    version,
    sample,
    field,
    slice,
    streamlines,
    focus,
    onVisualization,
  ]);
  const change = (name: keyof AeroSettings, value: number | Vec3) =>
    setSettings((s) => ({ ...s, [name]: value }));
  const run = () => {
    stop();
    setError('');
    setSample(null);
    setPreparedState(null);
    setFailedBody(null);
    setStatus('');
    setPaused(false);
    if (!navigator.gpu) {
      setError(
        text(
          '当前浏览器不支持 WebGPU。请检查硬件加速，使用支持 WebGPU 的浏览器。',
          'WebGPU is unavailable. Check hardware acceleration and use a supported browser.'
        )
      );
      return;
    }
    const id = crypto.randomUUID();
    jobId.current = id;
    try {
      const w = new Worker(new URL('../../services/cae/aero/lbm.worker.ts', import.meta.url), {
        type: 'module',
      });
      worker.current = w;
      w.onmessage = (event: MessageEvent<AeroEvent>) => {
        const msg = event.data;
        if (msg.jobId !== jobId.current || currentIdentity.current !== identity) return;
        if (msg.type === 'mesh') setPreparedState({ identity, grid: msg.grid, report: msg.report });
        if (msg.type === 'stage') setStatus(msg.stage);
        if (msg.type === 'paused') setPaused(true);
        if (msg.type === 'sample' || msg.type === 'completed') setSample(msg.sample);
        if (msg.type === 'completed') {
          setRunning(false);
          setStatus(
            text('已达到设定步数 · 实验性试算', 'Step limit reached · experimental result')
          );
          stop();
        }
        if (msg.type === 'error') {
          setError(msg.error);
          setFailedBody(msg.bodyIndex ?? null);
          setRunning(false);
          setSample(null);
          stop();
        }
      };
      w.onerror = (e) => {
        if (jobId.current === id) {
          setError(e.message || 'GPU worker failed');
          setRunning(false);
          setSample(null);
          stop();
        }
      };
      setRunning(true);
      w.postMessage({ type: 'start', jobId: id, meshes, settings });
    } catch (e) {
      stop();
      setRunning(false);
      setError(String(e));
    }
  };
  const exportResult = () => {
    if (!sample) return;
    const { velocity, solid, ...metadata } = sample;
    const blob = new Blob(
      [
        zipSync(
          {
            'metadata.json': strToU8(
              JSON.stringify(
                {
                  schema: 'innocad-aero-v1',
                  experimental: true,
                  boundary: 'voxel halfway bounce-back',
                  settings,
                  ...metadata,
                  layout:
                    'x fastest, then y, then z; velocity-pressure.f32: little-endian float32 [u,v,w,p] in flow coordinates, m/s and Pa; solid.u32: little-endian uint32 mask; coordinates: cell centers, m',
                },
                null,
                2
              )
            ),
            'velocity-pressure.f32': new Uint8Array(velocity.buffer as ArrayBuffer),
            'solid.u32': new Uint8Array(solid.buffer as ArrayBuffer),
            'history.csv': strToU8(
              'step,time_s,drag_N,lateral_N,lift_N,Cd,Cl,relative_change\n' +
                sample.history
                  .map((d) =>
                    [d.step, d.seconds, ...d.force, d.cd, d.cl, d.relativeChange].join(',')
                  )
                  .join('\n')
            ),
          },
          { level: 1 }
        ) as Uint8Array<ArrayBuffer>,
      ],
      { type: 'application/zip' }
    );
    const url = URL.createObjectURL(blob),
      a = document.createElement('a');
    a.href = url;
    a.download = 'aerodynamics-experimental.zip';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const number = (name: Exclude<keyof AeroSettings, 'direction'>, label: string, step = 'any') => (
    <label className="production-field" key={name}>
      <span>{label}</span>
      <Input
        type="number"
        aria-label={label}
        value={Number.isFinite(settings[name]) ? settings[name] : ''}
        step={step}
        onChange={(e) => change(name, e.target.value === '' ? NaN : Number(e.target.value))}
      />
    </label>
  );
  return (
    <div className="aero-panel" data-testid="aerodynamics-panel">
      <section className="production-section">
        <h3>{text('空气动力学 · 实验性', 'Aerodynamics · experimental')}</h3>
        <p className="production-hint">
          {text(
            '本机 WebGPU · 三维 D3Q19 MRT。首版仅支持 Re ≤ 100 的低速层流；网格曲面采用阶梯近似，阻力仅供试算。',
            'On-device WebGPU · 3D D3Q19 MRT. Low-speed laminar flow only (Re ≤ 100). Voxel walls approximate curves; forces are exploratory.'
          )}
        </p>
        <Choice
          label={text('分析对象', 'Analysis object')}
          value={body}
          options={[
            ['all', text('整个装配体', 'Whole assembly')],
            ...bodies.map((_, i): [string, string] => [
              String(i),
              text(`实体 ${i + 1}`, `Body ${i + 1}`),
            ]),
          ]}
          onChange={setBody}
        />
        {number('speed', text('来流速度 (m/s)', 'Wind speed (m/s)'))}
        <Choice
          label={text('来流方向', 'Flow direction')}
          value={settings.direction.join(',')}
          options={[
            ['1,0,0', '+X'],
            ['-1,0,0', '−X'],
            ['0,1,0', '+Y'],
            ['0,-1,0', '−Y'],
            ['0,0,1', '+Z'],
            ['0,0,-1', '−Z'],
          ]}
          onChange={(v) => change('direction', v.split(',').map(Number) as Vec3)}
        />
        <div className="production-fields">
          {number('density', text('空气密度 (kg/m³)', 'Air density (kg/m³)'))}
          {number('viscosity', text('运动黏度 (m²/s)', 'Kinematic viscosity (m²/s)'))}
          {number('temperature', text('温度 (°C)', 'Temperature (°C)'))}
        </div>
        <Choice
          label={text('对象最长边格数', 'Cells along object length')}
          value={String(settings.resolution)}
          options={[6, 8, 12, 16].map((n) => [String(n), `${n}`])}
          onChange={(v) => change('resolution', Number(v))}
        />
        <p className="production-hint">
          {text(
            '体素偏差过大时自动尝试预算内更细的网格。封闭内腔按外轮廓分析；对外开放的孔洞和通道保留。',
            'Large voxel errors retry on finer grids within budget. Sealed cavities use the outer envelope; open holes and ducts are retained.'
          )}
        </p>
        {plan.resolution > settings.resolution ? (
          <p className="production-note">
            {text(
              `模型外形偏薄，将从 ${plan.resolution} 格档位开始解析。`,
              `Thin bounds: geometry preparation starts at resolution ${plan.resolution}.`
            )}
          </p>
        ) : null}
        <details>
          <summary>{text('计算域与求解设置', 'Domain and solver settings')}</summary>
          {number('upstream', text('上游距离 (L)', 'Upstream distance (L)'))}
          {number('downstream', text('下游距离 (L)', 'Downstream distance (L)'))}
          {number('lateral', text('四周距离 (L)', 'Lateral distance (L)'))}
          {number('steps', text('最大步数', 'Maximum steps'), '100')}
          {number(
            'referenceArea',
            text('参考面积 (m²，0 为自动投影)', 'Reference area (m², 0 = projected)'),
            'any'
          )}
        </details>
        {effectiveGrid ? (
          <p className="production-hint" data-testid="aero-grid-plan">
            {effectiveGrid.counts.join(' × ')} · {effectiveGrid.cells.toLocaleString()}{' '}
            {text('格', 'cells')} · {text('GPU 缓冲预算', 'GPU buffer budget')}{' '}
            {Math.ceil(effectiveGrid.estimatedBytes / 1048576)} MiB
            <br />
            Δx = {format(effectiveGrid.dx * 1000)} mm · Re = {format(effectiveGrid.reynolds)} · τ ={' '}
            {format(effectiveGrid.tau)}
            <br />
            {text(
              `流经整个计算域约需 ${effectiveGrid.flowThroughSteps} 步。GPU 内存为估算，主内存另计；以实际分配为准。`,
              `One domain transit ≈ ${effectiveGrid.flowThroughSteps} steps. GPU memory is estimated, with additional CPU memory; allocation may fail.`
            )}
          </p>
        ) : (
          <p className="production-error" role="alert">
            {plan.error}
          </p>
        )}
        {meshReport ? (
          <p className="production-note" data-testid="aero-mesh-report">
            {text(
              `实际解析档位 ${meshReport.resolvedResolution}（请求 ${meshReport.requestedResolution}） · 已排除 ${meshReport.ignoredCavityShells} 个封闭内腔边界。${meshReport.attempts.length ? '已自动加密重试。' : ''}`,
              `Resolved resolution ${meshReport.resolvedResolution} (requested ${meshReport.requestedResolution}) · ${meshReport.ignoredCavityShells} sealed cavity boundaries excluded.${meshReport.attempts.length ? ' Automatically refined.' : ''}`
            )}
          </p>
        ) : null}
        {error ? (
          <>
            <p className="production-error" role="alert">
              {error}
            </p>
            {body === 'all' && failedBody !== null && bodies.length > 1 && bodies[failedBody] ? (
              <Button variant="secondary" onClick={() => setBody(String(failedBody))}>
                {text(`单独分析实体 ${failedBody + 1}`, `Analyze body ${failedBody + 1} alone`)}
              </Button>
            ) : null}
          </>
        ) : null}
        <div className="production-actions">
          <Button disabled={running || !plan.grid} onClick={run}>
            {text('开始空气动力学仿真', 'Run aerodynamics')}
          </Button>
          {running ? (
            <>
              <Button
                variant="secondary"
                onClick={() => {
                  worker.current?.postMessage({
                    type: paused ? 'resume' : 'pause',
                    jobId: jobId.current,
                  });
                  setPaused(!paused);
                }}
              >
                {paused ? text('继续', 'Resume') : text('暂停', 'Pause')}
              </Button>
              <Button
                variant="secondary"
                onClick={() => {
                  stop();
                  setRunning(false);
                  setPaused(false);
                  setStatus(
                    text(
                      '已取消 · 保留最后一帧试算结果',
                      'Cancelled · last exploratory frame retained'
                    )
                  );
                }}
              >
                {text('取消', 'Cancel')}
              </Button>
            </>
          ) : null}
        </div>
        {running || status ? (
          <div role="status" className="production-progress">
            <progress value={sample?.diagnostics.step ?? 0} max={settings.steps} />
            <span>
              {paused ? text('已暂停；返回页面后可继续', 'Paused; resume when ready') : status} ·{' '}
              {sample?.diagnostics.step ?? 0}/{settings.steps}
            </span>
          </div>
        ) : null}
        <p className="production-hint">
          {text(
            '切换项目或关闭面板会停止计算。页面隐藏时自动暂停。几何与流场不上传服务器。',
            'Switching analysis or closing this panel stops computation. Hidden pages pause automatically. Geometry and flow fields stay on this device.'
          )}
        </p>
      </section>
      <section className="production-section">
        <Button variant="secondary" onClick={() => setFocus((n) => n + 1)}>
          {text('聚焦零件与尾流', 'Focus body and wake')}
        </Button>
        <h3>{text('流场显示', 'Flow visualization')}</h3>
        <Choice
          label={text('流场变量', 'Flow field')}
          value={field}
          options={[
            ['velocity', text('速度大小 (m/s)', 'Speed (m/s)')],
            ['pressure', text('表压 (Pa)', 'Gauge pressure (Pa)')],
          ]}
          onChange={(v) => setField(v as 'velocity' | 'pressure')}
        />
        <label className="production-field">
          <span>{text('截面位置（流场 Z）', 'Slice position (flow Z)')}</span>
          <input
            aria-label={text('截面位置', 'Slice position')}
            type="range"
            min="0"
            max="1"
            step="0.01"
            value={slice}
            onChange={(e) => setSlice(Number(e.target.value))}
          />
        </label>
        <Button
          variant="secondary"
          aria-pressed={streamlines}
          onClick={() => setStreamlines(!streamlines)}
        >
          {text('显示流线', 'Show streamlines')}
        </Button>
        {sample ? (
          <>
            <p className="production-hint" data-testid="aero-result">
              {text('试算结果 · 未经工程验证', 'Exploratory result · not engineering validated')} ·{' '}
              {sample.diagnostics.stable
                ? text('力变化趋稳', 'Force plateau detected')
                : text('尚未达到稳定统计条件', 'Not statistically settled')}
            </p>
            <div className="production-metrics">
              <div>
                <span>{text('瞬时阻力', 'Instantaneous drag')}</span>
                <strong>{format(sample.diagnostics.force[0])} N</strong>
              </div>
              <div>
                <span>{text('瞬时升力（流场 +Z）', 'Instantaneous lift (flow +Z)')}</span>
                <strong>{format(sample.diagnostics.force[2])} N</strong>
              </div>
              <div>
                <span>Cd / Cl</span>
                <strong>
                  {format(sample.diagnostics.cd)} / {format(sample.diagnostics.cl)}
                </strong>
              </div>
              <div>
                <span>{text('物理时间', 'Physical time')}</span>
                <strong>{format(sample.diagnostics.seconds)} s</strong>
              </div>
            </div>
            <p className="production-hint">
              Aref = {format(sample.referenceArea)} m² ·{' '}
              {meshReport?.ignoredCavityShells
                ? text(
                    '体素/外部包络合计体积差',
                    'Voxel / summed exterior envelope volume difference'
                  )
                : text('体素/实体合计体积差', 'Voxel / summed solid volume difference')}{' '}
              {(sample.volumeError * 100).toFixed(1)}%<br />
              {text('力相邻采样变化', 'Force change between samples')}{' '}
              {(sample.diagnostics.relativeChange * 100).toFixed(2)}% · Ma lattice ={' '}
              {format(sample.diagnostics.maxMach)}
            </p>
            <div className="aero-legend">
              <span>{format(range[0])}</span>
              <i />
              <span>
                {format(range[1])} {field === 'velocity' ? 'm/s' : 'Pa'}
              </span>
            </div>
            <p className="production-hint">
              {text(
                '色标随当前帧范围变化；流线由当前速度场积分，表示流动方向。',
                'Colors use the current frame range; streamlines integrate the computed velocity field.'
              )}
            </p>
            <div className="production-actions">
              <Button variant="secondary" onClick={exportResult}>
                {text('导出流场与历史', 'Export field and history')}
              </Button>
              {storageKey ? (
                <Button
                  variant="secondary"
                  onClick={() => {
                    void saveAeroResult(identity, sample)
                      .then(() =>
                        setStatus(
                          text(
                            '已保存本机结果快照（不含续算状态）',
                            'Local result saved (not a restart checkpoint)'
                          )
                        )
                      )
                      .catch((e) => setError(String(e)));
                  }}
                >
                  {text('保存本机结果', 'Save local result')}
                </Button>
              ) : null}
            </div>
          </>
        ) : (
          <p className="production-hint">
            {text('开始求解后显示计算流场。', 'Computed flow appears after starting the solver.')}
          </p>
        )}
        {storageKey ? (
          <Button
            variant="secondary"
            disabled={running}
            onClick={() => {
              void loadAeroResult(identity)
                .then((saved) => {
                  if (currentIdentity.current !== identity) return;
                  if (saved) setSample(saved);
                  setStatus(
                    saved
                      ? text(
                          '已载入匹配当前几何与参数的结果',
                          'Loaded result matching geometry and settings'
                        )
                      : text(
                          '没有匹配当前几何与参数的本机结果',
                          'No local result matches this geometry and settings'
                        )
                  );
                })
                .catch((e) => setError(String(e)));
            }}
          >
            {text('载入本机结果', 'Load local result')}
          </Button>
        ) : null}
      </section>
    </div>
  );
}
