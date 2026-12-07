import { useEffect, useMemo, useRef, useState } from 'react';
import { Box3, Vector3 } from 'three';
import { Button, Input } from './ui';
import { useI18n } from '../i18n';
import { getPlatform } from '../platform';
import { notifySuccess } from '../utils/notifications';
import {
  ASSET_LIMITS,
  assetFormat,
  UNIT_MM,
  type AssetUnit,
  type ReferenceAssetInput,
  type Vec3,
} from '../services/referenceAssets/types';
import {
  referenceWorldBounds,
  type ReferencePlacement,
} from '../services/referenceAssets/document';
import type { ReferenceWorkspace } from '../hooks/useReferenceAssets';
import type { ReferencePick } from './ReferenceAssetLayer';
import './ReferenceAssetsPanel.css';

export function ReferenceAssetsPanel({
  workspace,
  onClose,
  onFocus,
  measuring,
  onMeasuring,
  points,
  onClearPoints,
}: {
  workspace: ReferenceWorkspace;
  onClose: () => void;
  onFocus: (box: Box3) => void;
  measuring: boolean;
  onMeasuring: (value: boolean) => void;
  points: ReferencePick[];
  onClearPoints: () => void;
}) {
  const { locale } = useI18n();
  const text = (zh: string, en: string) => (locale === 'en' ? en : zh);
  const [input, setInput] = useState<ReferenceAssetInput | null>(null);
  const [unit, setUnit] = useState<AssetUnit | ''>('');
  const [selected, setSelected] = useState('');
  const [error, setError] = useState('');
  const [localBusy, setLocalBusy] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      controller.current?.abort();
    };
  }, []);
  const busy = localBusy || workspace.busy;
  const item =
    workspace.document.items.find((item) => item.id === selected) ??
    workspace.document.items[workspace.document.items.length - 1];
  const record = item ? workspace.document.records[item.id] : undefined;
  const bounds = useMemo(
    () => (record && item ? referenceWorldBounds(record, item) : null),
    [record, item]
  );
  const run = async (fn: (signal: AbortSignal) => Promise<void>) => {
    if (controller.current) return;
    const abort = new AbortController();
    controller.current = abort;
    setLocalBusy(true);
    setError('');
    try {
      await fn(abort.signal);
    } catch (error) {
      if (alive.current && !abort.signal.aborted)
        setError(error instanceof Error ? error.message : String(error));
    } finally {
      if (controller.current === abort) controller.current = null;
      if (alive.current) setLocalBusy(false);
    }
  };
  const pickFile = (companion = false) =>
    run(async (signal) => {
      const file = await getPlatform().fileOpenBinary(
        [
          {
            name: companion ? 'OBJ material' : 'Reference CAD',
            extensions: companion ? ['mtl'] : ['stl', 'step', 'stp', '3mf', 'obj'],
          },
        ],
        ASSET_LIMITS.sourceBytes
      );
      signal.throwIfAborted();
      if (!file) return;
      if (companion && input) {
        const next = [
          ...(input.companions ?? []).filter((f) => f.name !== file.name),
          { name: file.name, bytes: file.data },
        ];
        setInput({ ...input, companions: next });
      } else {
        assetFormat(file.name);
        setInput({ name: file.name, bytes: file.data });
        setUnit('');
      }
    });
  const format = input ? assetFormat(input.name) : null;
  const unitRequired = format === 'stl' || format === 'obj';
  const importInput = () =>
    run(async (signal) => {
      if (!input) return;
      if (unitRequired && !unit)
        throw new Error(text('请先选择原件单位。', 'Choose the source unit first.'));
      const result = await workspace.importAsset({ ...input, unit: unit || undefined }, signal);
      signal.throwIfAborted();
      if (result.type === 'add') setSelected(result.record.id);
      setInput(null);
      onClearPoints();
    });
  const size = bounds?.getSize(new Vector3()).toArray();
  const distance =
    points.length === 2
      ? new Vector3(...points[0].point).distanceTo(new Vector3(...points[1].point))
      : null;
  return (
    <aside
      className="reference-panel"
      data-testid="reference-assets-panel"
      aria-label={text('参考模型', 'Reference models')}
    >
      <header>
        <h2>{text('参考模型', 'Reference models')}</h2>
        <Button variant="ghost" size="sm" onClick={onClose}>
          {text('关闭', 'Close')}
        </Button>
      </header>
      <div className="reference-panel__body">
        <p className="reference-panel__hint">
          {text(
            '原件保存在本设备，按账户和模型隔离；可随项目包携带单位与位姿。云同步尚不包含参考件。',
            'Originals are saved on this device, scoped to your account and model. Project packages include originals, units and placement. Cloud sync does not include references yet.'
          )}
        </p>
        {!workspace.ready && !workspace.error ? (
          <p role="status">{text('正在读取参考模型…', 'Loading references…')}</p>
        ) : null}
        {workspace.error ? (
          <div role="alert">
            <p>{workspace.error}</p>
            <Button onClick={() => void workspace.reload()}>
              {text('重试读取', 'Retry loading')}
            </Button>
          </div>
        ) : null}
        <div className="reference-panel__actions">
          <Button
            onClick={() => void pickFile()}
            disabled={busy || !workspace.ready}
            data-testid="reference-choose"
          >
            {text('选择参考文件', 'Choose reference file')}
          </Button>
        </div>
        {input ? (
          <section className="reference-panel__staging">
            <strong>{input.name}</strong>
            <small>
              {(input.bytes.byteLength / 1024).toFixed(1)} KiB · {format?.toUpperCase()}
            </small>
            {unitRequired ? (
              <label>
                {text('原件单位', 'Source unit')}
                <select
                  aria-label={text('原件单位', 'Source unit')}
                  value={unit}
                  disabled={busy}
                  onChange={(e) => setUnit(e.target.value as AssetUnit | '')}
                >
                  <option value="">{text('请选择；不自动推断', 'Choose; never inferred')}</option>
                  {Object.keys(UNIT_MM).map((unit) => (
                    <option key={unit} value={unit}>
                      {unit}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <p>{text('使用文件声明的单位，显示归一为 mm。', 'Use file units; display in mm.')}</p>
            )}
            {format === 'obj' ? (
              <>
                <Button disabled={busy} onClick={() => void pickFile(true)}>
                  {text('添加 MTL 材质', 'Add MTL material')}
                </Button>
                <ul>
                  {input.companions?.map((f) => (
                    <li key={f.name}>{f.name}</li>
                  ))}
                </ul>
              </>
            ) : null}
            <div className="reference-panel__actions">
              <Button
                variant="primary"
                disabled={busy || !workspace.ready}
                onClick={() => void importInput()}
                data-testid="reference-import"
              >
                {text('导入参考模型', 'Import reference')}
              </Button>
              <Button disabled={busy} onClick={() => setInput(null)}>
                {text('清除待导入文件', 'Clear pending file')}
              </Button>
            </div>
          </section>
        ) : null}
        {busy ? (
          <div role="status" className="reference-panel__actions">
            <span>{text('正在处理…', 'Working…')}</span>
            <Button onClick={() => controller.current?.abort()}>{text('取消', 'Cancel')}</Button>
          </div>
        ) : null}
        {error ? (
          <p role="alert" className="reference-panel__error">
            {error}
          </p>
        ) : null}
        <h3>
          {text('模型清单', 'Model list')} ({workspace.document.items.length})
        </h3>
        {!workspace.document.items.length ? (
          <p className="reference-panel__hint">
            {text(
              '支持 STL、STEP、3MF、OBJ。选择原件后可查看、定位和量测。',
              'STL, STEP, 3MF and OBJ. Choose an original to view, position and measure.'
            )}
          </p>
        ) : (
          <div className="reference-panel__list">
            {workspace.document.items.map((entry) => (
              <Button
                key={entry.id}
                size="sm"
                isActive={entry.id === item?.id}
                onClick={() => setSelected(entry.id)}
                data-testid="reference-item"
              >
                {entry.name}
                {entry.visible ? '' : text('（隐藏）', ' (hidden)')}
              </Button>
            ))}
          </div>
        )}
        {item && record ? (
          <section data-testid="reference-details">
            <h3>{item.name}</h3>
            <Button
              variant="primary"
              disabled={busy || !workspace.ready}
              data-testid="reference-create-machining"
              onClick={() =>
                void run(async (signal) => {
                  const result = await workspace.createMachiningCopy(item.id, signal);
                  notifySuccess(text('已创建加工副本', 'Machining copy created'), {
                    description: text(
                      `保留 ${result.summary.geometryGroups} 个独立零件，可继续用 AI 修改。`,
                      `${result.summary.geometryGroups} independent parts retained. Describe edits to the AI.`
                    ),
                  });
                  if (alive.current) onClearPoints();
                })
              }
            >
              {text('转为可加工模型', 'Create machining copy')}
            </Button>
            <p className="reference-panel__hint">
              {text(
                '新建副本，保留独立零件、名称、原位置和单色，可用 AI 继续加工。单件多色表面以主色近似，完整颜色保留在原件中；不恢复参数或装配约束。',
                'Create a copy with separate named parts, original placement and uniform colors for AI machining. Multi-color surfaces use their dominant color; full colors stay in the original. Parameters and assembly constraints are not recovered.'
              )}
            </p>
            <p className="reference-panel__hint">
              {record.parsed.format.toUpperCase()} · {record.parsed.sourceUnit} → mm ·{' '}
              {record.parsed.meshes.length} {text('网格定义', 'mesh definitions')} /{' '}
              {record.parsed.instances.length} {text('实例', 'instances')}
            </p>
            <div className="reference-panel__actions">
              <Button
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    await workspace.update({ ...item, visible: !item.visible });
                    onClearPoints();
                  })
                }
              >
                {item.visible ? text('隐藏', 'Hide') : text('显示', 'Show')}
              </Button>
              <Button disabled={!item.visible || busy} onClick={() => bounds && onFocus(bounds)}>
                {text('聚焦', 'Focus')}
              </Button>
              <Button
                variant="danger"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    await workspace.remove(item.id);
                    onClearPoints();
                  })
                }
              >
                {text('移除参考模型', 'Remove reference')}
              </Button>
            </div>
            <p data-testid="reference-size">
              {text('变换后外廓', 'Placed bounds')} XYZ:{' '}
              {size?.map((n) => n.toFixed(3)).join(' × ')} mm
            </p>
            <p className="reference-panel__hint">
              {text(
                '数值来自实际显示网格，包含文件实例和当前位姿。不是参数历史或精确 B-Rep 量测。',
                'Measured from display mesh vertices, including source instances and placement. No feature history or exact B-Rep measurements.'
              )}
            </p>
            <PlacementEditor
              key={`${item.id}:${workspace.document.revision}`}
              item={item}
              busy={busy}
              apply={(placement) =>
                void run(async () => {
                  await workspace.update(placement);
                  onClearPoints();
                })
              }
            />
            <details>
              <summary>{text('原件、名称与解析说明', 'Originals, names and parser notes')}</summary>
              <p>{record.parsed.parser}</p>
              {record.originParser && record.originParser !== record.parsed.parser ? (
                <p>
                  {text('原包解析器：', 'Original package parser: ')}
                  {record.originParser}
                </p>
              ) : null}
              <p className="reference-panel__hash">SHA-256: {record.parsed.sha256}</p>
              <div className="reference-panel__actions">
                {record.originals.map((file) => (
                  <Button
                    key={file.name}
                    size="sm"
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        await getPlatform().fileExport(file.bytes, file.name, [
                          { name: 'Original file', extensions: [file.name.split('.').pop()!] },
                        ]);
                      })
                    }
                  >
                    {text('下载原件 ', 'Download original ')}
                    {file.name}
                  </Button>
                ))}
              </div>
              <ul>
                {record.parsed.instances.map((instance) => (
                  <li key={instance.id}>{instance.path.join(' / ') || instance.name}</li>
                ))}
              </ul>
              {record.parsed.warnings.map((warning, i) => (
                <p key={i}>{warning}</p>
              ))}
            </details>
          </section>
        ) : null}
        <section>
          <h3>{text('两点距离', 'Point distance')}</h3>
          <Button
            isActive={measuring}
            disabled={!workspace.document.items.some((item) => item.visible)}
            onClick={() => onMeasuring(!measuring)}
            data-testid="reference-measure"
            aria-pressed={measuring}
          >
            {measuring
              ? text('结束取点', 'Finish picking')
              : text('在参考面上取两点', 'Pick two reference points')}
          </Button>
          <p className="reference-panel__hint">
            {text(
              '点击可见参考面的两个位置；坐标和距离单位为 mm，属于显示网格近似。改动位姿后重新取点。',
              'Click two visible reference surface points. Coordinates and distance are in mm, approximated from display meshes. Pick again after placement changes.'
            )}
          </p>
          <ol>
            {points.map((pick, i) => (
              <li key={i}>
                {i === 0 ? 'A' : 'B'}: {pick.point.map((n) => n.toFixed(3)).join(', ')}
              </li>
            ))}
          </ol>
          <output data-testid="reference-distance">
            {distance !== null
              ? `${distance.toFixed(3)} mm`
              : text('等待两个点', 'Waiting for two points')}
          </output>
          {points.length ? (
            <Button variant="ghost" onClick={onClearPoints}>
              {text('清除量测', 'Clear measurement')}
            </Button>
          ) : null}
        </section>
        <p className="reference-panel__hint">
          {text(
            '参考件暂不参与 SCAD 布尔、当前模型导出或生产验收。装配与打印交付将在后续工作包统一接入。',
            'References do not yet participate in SCAD booleans, model exports or production review. Assembly and print delivery follow in later work packages.'
          )}
        </p>
      </div>
    </aside>
  );
}
function PlacementEditor({
  item,
  busy,
  apply,
}: {
  item: ReferencePlacement;
  busy: boolean;
  apply: (placement: ReferencePlacement) => void;
}) {
  const { locale } = useI18n();
  const [position, setPosition] = useState(item.position.map(String)),
    [rotation, setRotation] = useState(item.rotation.map(String));
  const valid = [...position, ...rotation].every(
    (v) => v.trim() !== '' && Number.isFinite(Number(v)) && Math.abs(Number(v)) <= 1e9
  );
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (valid && !busy)
          apply({
            ...item,
            position: position.map(Number) as Vec3,
            rotation: rotation.map(Number) as Vec3,
          });
      }}
    >
      {(['position', 'rotation'] as const).map((kind) => (
        <fieldset key={kind}>
          <legend>
            {kind === 'position'
              ? locale === 'en'
                ? 'Position (mm)'
                : '位置（mm）'
              : locale === 'en'
                ? 'Rotation (degrees)'
                : '旋转（度）'}
          </legend>
          <div className="reference-panel__coordinates">
            {['X', 'Y', 'Z'].map((axis, i) => (
              <label key={axis}>
                {axis}
                <Input
                  type="number"
                  step="any"
                  aria-label={`${kind} ${axis}`}
                  value={(kind === 'position' ? position : rotation)[i]}
                  disabled={busy}
                  onChange={(event) =>
                    (kind === 'position' ? setPosition : setRotation)((old) =>
                      old.map((v, j) => (i === j ? event.target.value : v))
                    )
                  }
                />
              </label>
            ))}
          </div>
        </fieldset>
      ))}
      <p className="reference-panel__hint">
        {locale === 'en'
          ? 'Rotate X → Y → Z about the original origin, then translate.'
          : '绕原件原点依次旋转 X → Y → Z，再平移。'}
      </p>
      <Button type="submit" disabled={busy || !valid} data-testid="reference-apply-placement">
        {locale === 'en' ? 'Apply placement' : '应用位姿'}
      </Button>
    </form>
  );
}
