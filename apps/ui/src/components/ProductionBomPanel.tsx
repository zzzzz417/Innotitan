import { useEffect, useRef, useState } from 'react';
import { TbDownload, TbPlus, TbSparkles, TbTrash } from 'react-icons/tb';
import { useI18n } from '../i18n';
import { useProjectStore } from '../stores/projectStore';
import { useAiProviderConfigs } from '../stores/aiProviderConfigStore';
import { getStoredModel } from '../stores/apiKeyStore';
import {
  bomSourceContext,
  bomWeightSummary,
  MATERIAL_CATEGORIES,
  safeWeightUrl,
} from '../services/production/bom';
import { generateMaterialBom } from '../services/production/bomAi';
import { exportBomCsv, validateBom } from '../services/production/exports';
import type { BomRow, ManufacturingSettings, ProductionMesh } from '../services/production/types';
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
import './ProductionBomPanel.css';

type Proposal = Awaited<ReturnType<typeof generateMaterialBom>>;
interface Props {
  rows: BomRow[];
  onChange: (rows: BomRow[]) => void;
  mesh: ProductionMesh | null;
  settings: ManufacturingSettings;
  filePath?: string | null;
  active: boolean;
  exporting: boolean;
  confirmed: boolean;
  onConfirm: () => void;
  onExport: (name: string, content: string) => Promise<void>;
}

export function ProductionBomPanel({
  rows,
  onChange,
  mesh,
  settings,
  filePath,
  active,
  exporting,
  confirmed,
  onConfirm,
  onExport,
}: Props) {
  const { locale } = useI18n();
  const en = locale === 'en';
  const text = (zh: string, english: string) => (en ? english : zh);
  const configs = useAiProviderConfigs().configs;
  const [modelId, setModelId] = useState(getStoredModel);
  const selected = configs.find((c) => c.model === modelId)?.model ?? configs[0]?.model ?? '';
  const [instructions, setInstructions] = useState('');
  const [phase, setPhase] = useState<'analyzing' | 'searching' | 'generating' | null>(null);
  const [proposal, setProposal] = useState<(Proposal & { key: string }) | null>(null);
  const [error, setError] = useState('');
  const request = useRef<AbortController | null>(null);
  const files = useProjectStore((s) => s.files);
  const target = useProjectStore((s) => filePath ?? s.renderTargetPath);
  const context = bomSourceContext(files, target);
  const contentVersion = useProjectStore((s) => s.contentVersion);
  const key = JSON.stringify([
    context,
    contentVersion,
    settings,
    instructions,
    selected,
    mesh?.version,
  ]);
  const latestKey = useRef(key);
  latestKey.current = key;
  useEffect(() => {
    request.current?.abort();
    request.current = null;
    setPhase(null);
    setProposal(null);
  }, [key, active]);
  useEffect(() => () => request.current?.abort(), []);

  const generate = async () => {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setError('');
    setProposal(null);
    setPhase('analyzing');
    try {
      const result = await generateMaterialBom(
        {
          context,
          settings,
          instructions,
          modelId: selected,
          english: en,
          mesh: mesh
            ? {
                min: mesh.min,
                max: mesh.max,
                volume: mesh.closed ? mesh.volume : 0,
                closed: mesh.closed,
                solidCount: mesh.solidCount,
              }
            : null,
        },
        controller.signal,
        setPhase
      );
      if (!controller.signal.aborted && latestKey.current === key) setProposal({ ...result, key });
    } catch (err) {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (request.current === controller) {
        request.current = null;
        setPhase(null);
      }
    }
  };
  const edit = (id: string, patch: Partial<BomRow>) =>
    onChange(rows.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  const editWeightInput = (row: BomRow, patch: Partial<BomRow>) =>
    edit(row.id, {
      ...patch,
      weightKg: null,
      weightSources: [],
      weightBasis: text(
        '物料或数量已修改，请重新核对重量。',
        'Material or quantity changed; recalculate weight.'
      ),
    });
  const labels = en
    ? ['Steel', 'Aluminum', 'Other metals', 'Plastic', 'Wood', 'Other']
    : MATERIAL_CATEGORIES;
  const displayCategory = (category: string) =>
    labels[MATERIAL_CATEGORIES.indexOf(category as (typeof MATERIAL_CATEGORIES)[number])] ??
    category;
  const summary = bomWeightSummary(rows);
  const knownWeight = summary.reduce((sum, group) => sum + group.weightKg, 0);
  const unknown = summary.reduce((sum, group) => sum + group.unknown, 0);

  function table(items: BomRow[], editable: boolean) {
    return (
      <div className="production-bom-table-scroll">
        <table
          className="production-bom-table"
          aria-label={
            editable
              ? text('生产物料清单', 'Bill of materials')
              : text('AI 物料建议', 'AI material proposal')
          }
        >
          <thead>
            <tr>
              {[
                text('物料（材料）大类', 'Material category'),
                text('规格', 'Specification'),
                text('数量', 'Quantity'),
                text('重量 · kg（合计）', 'Total weight · kg'),
                text('操作', 'Actions'),
              ].map((label) => (
                <th key={label} scope="col">
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {items.map((row, i) => (
              <tr key={row.id}>
                <td>
                  {editable ? (
                    <Input
                      aria-label={`${text('材料大类', 'Material category')} ${i + 1}`}
                      list="production-material-categories"
                      value={row.category ?? row.material}
                      onChange={(e) =>
                        editWeightInput(row, { category: e.target.value, material: e.target.value })
                      }
                    />
                  ) : (
                    displayCategory(row.category ?? row.material)
                  )}
                </td>
                <td>
                  {editable ? (
                    <textarea
                      className="production-bom-specification"
                      aria-label={`${text('规格', 'Specification')} ${i + 1}`}
                      value={row.specification ?? row.name}
                      onChange={(e) =>
                        editWeightInput(row, {
                          specification: e.target.value,
                          name: e.target.value,
                        })
                      }
                    />
                  ) : (
                    row.specification
                  )}
                  <details className="production-bom-evidence">
                    <summary>{text('重量依据与零件信息', 'Weight basis and part details')}</summary>
                    {editable ? (
                      <label>
                        {text('重量依据', 'Weight basis')}
                        <textarea
                          aria-label={`${text('重量依据', 'Weight basis')} ${i + 1}`}
                          maxLength={2000}
                          value={row.weightBasis ?? ''}
                          onChange={(e) => edit(row.id, { weightBasis: e.target.value })}
                        />
                      </label>
                    ) : (
                      <p>{row.weightBasis}</p>
                    )}
                    {row.weightSources
                      ?.filter((s) => safeWeightUrl(s.url))
                      .map((s) => (
                        <a key={s.url} href={s.url} target="_blank" rel="noreferrer">
                          {s.title}
                        </a>
                      ))}
                    {editable && (
                      <div className="production-grid">
                        {(
                          [
                            ['partNumber', text('零件号', 'Part number')],
                            ['material', text('材料', 'Material')],
                            ['process', text('工艺', 'Process')],
                            ['revision', text('版本', 'Revision')],
                            ['tolerance', text('公差', 'Tolerance')],
                            ['finish', text('表面要求', 'Finish')],
                          ] as const
                        ).map(([field, label]) => (
                          <label key={field}>
                            {label}
                            <Input
                              aria-label={`${label} ${i + 1}`}
                              value={row[field]}
                              onChange={(e) =>
                                field === 'material'
                                  ? editWeightInput(row, { material: e.target.value })
                                  : edit(row.id, { [field]: e.target.value })
                              }
                            />
                          </label>
                        ))}
                      </div>
                    )}
                  </details>
                </td>
                <td>
                  {editable ? (
                    <>
                      <Input
                        type="number"
                        min="0"
                        step="any"
                        aria-label={`${text('数量', 'Quantity')} ${i + 1}`}
                        value={Number.isFinite(row.quantity) ? row.quantity : ''}
                        onChange={(e) =>
                          editWeightInput(row, {
                            quantity: e.target.value === '' ? NaN : Number(e.target.value),
                          })
                        }
                      />
                      <Input
                        aria-label={`${text('数量单位', 'Quantity unit')} ${i + 1}`}
                        value={row.unit ?? text('件', 'pcs')}
                        onChange={(e) => editWeightInput(row, { unit: e.target.value })}
                      />
                    </>
                  ) : (
                    `${row.quantity} ${row.unit}`
                  )}
                </td>
                <td>
                  {editable ? (
                    <Input
                      type="number"
                      min="0"
                      step="any"
                      placeholder={text('待确认', 'Unknown')}
                      aria-label={`${text('重量 kg', 'Weight kg')} ${i + 1}`}
                      value={row.weightKg ?? ''}
                      onChange={(e) =>
                        edit(row.id, {
                          weightKg: e.target.value === '' ? null : Number(e.target.value),
                          weightSources: [],
                          weightBasis: text(
                            '人工填写的行总重量。',
                            'Manually entered total row weight.'
                          ),
                        })
                      }
                    />
                  ) : (
                    (row.weightKg ?? text('待确认', 'Unknown'))
                  )}
                </td>
                <td>
                  {editable ? (
                    <IconButton
                      title={`${text('删除物料', 'Remove material')} ${i + 1}`}
                      onClick={() => onChange(rows.filter((r) => r.id !== row.id))}
                    >
                      <TbTrash />
                    </IconButton>
                  ) : (
                    '—'
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }

  return (
    <section className="production-section production-bom" data-testid="production-bom">
      <h3>{text('生产物料清单', 'Bill of materials')}</h3>
      <p className="production-note">
        {text(
          '按材料大类整理实际生产用料，钢管等标准件保留规格。重量为每行总重（kg）；AI 估算与联网参考可在此核对、修改。',
          'Group manufacturing materials by category and retain standard stock specifications. Weight is the total per row in kg; review and edit AI estimates and web references here.'
        )}
      </p>
      <div className="production-grid">
        <label className="production-field">
          <span>{text('AI 模型', 'AI model')}</span>
          <Select value={selected} onValueChange={setModelId} disabled={!!phase}>
            <SelectTrigger aria-label={text('BOM AI 模型', 'BOM AI model')}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {configs.map((c) => (
                <SelectItem key={c.model} value={c.model}>
                  {c.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </label>
        <label className="production-field">
          <span>{text('生产要求（可选）', 'Manufacturing requirements (optional)')}</span>
          <Input
            maxLength={2000}
            value={instructions}
            onChange={(e) => setInstructions(e.target.value)}
            placeholder={text('例如：主体用 Q235 钢，护盖用 ABS', 'e.g. steel frame, ABS cover')}
          />
        </label>
      </div>
      <div className="production-actions">
        <Button
          onClick={() => void generate()}
          disabled={!!phase || !selected || !target || !context.source[target] || !mesh}
        >
          <TbSparkles />
          {phase
            ? text('正在生成…', 'Generating…')
            : text('AI 生成材料与重量', 'Generate materials and weights')}
        </Button>
        {phase && (
          <Button
            variant="secondary"
            onClick={() => {
              request.current?.abort();
              request.current = null;
              setPhase(null);
            }}
          >
            {text('取消', 'Cancel')}
          </Button>
        )}
      </div>
      {phase && (
        <p role="status" className="production-note">
          {phase === 'searching'
            ? text(
                '正在联网查询材料密度与常见规格重量…',
                'Researching material densities and typical stock weights…'
              )
            : phase === 'analyzing'
              ? text(
                  '正在分析模型与生产要求…',
                  'Analyzing the model and manufacturing requirements…'
                )
              : text(
                  '正在汇总材料、数量与重量依据…',
                  'Compiling materials, quantities and weight evidence…'
                )}
        </p>
      )}
      {error && (
        <p role="alert" className="production-hint">
          {error}
        </p>
      )}
      {proposal && proposal.key === key && (
        <div className="production-bom-proposal">
          <h4>{text('AI 建议 · 核对后应用', 'AI proposal · review before applying')}</h4>
          <p>{proposal.assumptions}</p>
          <p>
            {proposal.searchStatus === 'complete'
              ? text(
                  '已联网查询，逐行展开查看重量依据与来源。',
                  'Web research completed; expand rows for evidence and sources.'
                )
              : proposal.searchStatus === 'unavailable'
                ? text(
                    '当前模型未启用联网搜索。以下为未联网核实的估算，可选择支持搜索的模型重新生成。',
                    'Web search is unavailable for this model. These estimates are unverified; choose a search-capable model to research them.'
                  )
                : text(
                    '部分联网查询失败或缺少引用，相关重量仍需核实。',
                    'Some searches failed or lacked citations; affected weights need verification.'
                  )}
          </p>
          {table(proposal.rows, false)}
          <div className="production-actions">
            <Button
              onClick={() => {
                onChange(
                  proposal.rows.map((row) => ({
                    ...row,
                    weightBasis: [row.weightBasis, proposal.assumptions]
                      .filter(Boolean)
                      .join('\n')
                      .slice(0, 2000),
                  }))
                );
                setProposal(null);
              }}
            >
              {text('应用并替换清单', 'Apply and replace BOM')}
            </Button>
            <Button variant="secondary" onClick={() => setProposal(null)}>
              {text('保留现有清单', 'Keep existing BOM')}
            </Button>
          </div>
        </div>
      )}
      <datalist id="production-material-categories">
        {MATERIAL_CATEGORIES.map((c) => (
          <option key={c} value={c}>
            {displayCategory(c)}
          </option>
        ))}
      </datalist>
      {table(rows, true)}
      <div className="production-bom-totals" aria-live="polite">
        <strong>
          {text('已知重量合计', 'Known weight total')}: {Number(knownWeight.toPrecision(6))} kg
          {unknown > 0 ? ` · ${unknown} ${text('项重量待确认', 'weights unknown')}` : ''}
        </strong>
        {summary.map((g) => (
          <span key={g.category}>
            {displayCategory(g.category)} · {Number(g.weightKg.toPrecision(6))} kg
            {g.unknown ? ` + ${g.unknown} ${text('项待确认', 'unknown')}` : ''}
          </span>
        ))}
      </div>
      <div className="production-actions">
        <Button
          variant="secondary"
          disabled={rows.length >= 200}
          onClick={() =>
            onChange([
              ...rows,
              {
                id: crypto.randomUUID(),
                partNumber: `M-${rows.length + 1}`,
                name: '',
                material: settings.material,
                category: '',
                specification: '',
                quantity: 1,
                unit: text('件', 'pcs'),
                weightKg: null,
                process: settings.process,
                revision: 'A',
                tolerance: settings.tolerance,
                finish: settings.finish,
              },
            ])
          }
        >
          <TbPlus />
          {text('添加物料', 'Add material')}
        </Button>
        <Button
          disabled={exporting || !validateBom(rows)}
          onClick={() => void onExport('BOM.csv', exportBomCsv(rows))}
        >
          <TbDownload />
          {text('导出 BOM', 'Export BOM')}
        </Button>
      </div>
      {!validateBom(rows) && (
        <p className="production-hint">
          {text(
            '请填写材料大类、规格和有效数量；重量可留空待确认，填写时须为非负数。',
            'Enter a material category, specification and valid quantity. Weight may remain unknown; entered weights must be nonnegative.'
          )}
        </p>
      )}
      <p className="production-note" role="status">
        {confirmed
          ? text(
              'BOM 已确认，可用于 2D 图纸；再次修改后需重新确认。',
              'BOM confirmed for 2D drawings; edits require reconfirmation.'
            )
          : text(
              'BOM 尚未确认。图纸材料栏将显示“材料未确认”。重量留空的项目仍会标为待确认。',
              'BOM is not confirmed. Drawings show “Material unconfirmed”. Blank weights remain unknown.'
            )}
      </p>
      <Button disabled={!validateBom(rows) || !mesh || !!phase || !!proposal} onClick={onConfirm}>
        {text('确认 BOM 并进入 2D 图纸', 'Confirm BOM and continue to 2D drawings')}
      </Button>
    </section>
  );
}
