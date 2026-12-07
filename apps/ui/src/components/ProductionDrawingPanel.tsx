import { startProductionJob } from '../services/production/workerJob';
import type { DrawingDraft } from '../services/production/draft';
import { MAX_DRAWING_TRIANGLES } from '../services/production/grid';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useI18n } from '../i18n';
import { Button, Input } from './ui';
import { type DrawingSheetOptions } from '../services/production/drawingSheet';
import type { BomRow, Axis } from '../services/production/types';
import {
  makeDrawingBook,
  type DrawingProjectionBook,
  type DrawingPage,
} from '../services/production/drawingBook';
import { drawingViewLayout } from '../services/production/drawingSheet';
import { strToU8, zipSync } from 'fflate';
import type { ManufacturingSettings, ProductionMesh } from '../services/production/types';
import { exportDrawingPdf, rasterizeDrawing } from '../services/production/drawingImage';

export interface ProductionDrawingDocument {
  svg: string;
  options: DrawingSheetOptions;
  pages: DrawingPage[];
}
export function ProductionDrawingPanel({
  mesh,
  draft,
  onDraftChange,
  active,
  bodies,
  rows,
  bomConfirmed = false,
  onReviewBom,
  sectionAxis,
  sectionRatio,
  settings,
  revision,
  onDocument,
  exportFile,
}: {
  mesh: ProductionMesh | null;
  draft: DrawingDraft;
  onDraftChange: (draft: DrawingDraft) => void;
  active: boolean;
  bodies: ProductionMesh[];
  rows: BomRow[];
  bomConfirmed?: boolean;
  onReviewBom?: () => void;
  sectionAxis: Axis;
  sectionRatio: number;
  settings: ManufacturingSettings;
  revision: string;
  onDocument: (doc: ProductionDrawingDocument | null) => void;
  exportFile: (name: string, data: string | Uint8Array) => Promise<void>;
}) {
  const { locale } = useI18n();
  const text = (zh: string, en: string) => (locale === 'en' ? en : zh);
  const { title, partNumber, notes, hiddenLines } = draft;
  const setTitle = (title: string) => onDraftChange({ ...draft, title });
  const setPartNumber = (partNumber: string) => onDraftChange({ ...draft, partNumber });
  const setNotes = (notes: string) => onDraftChange({ ...draft, notes });
  const setHiddenLines = (hiddenLines: boolean) => onDraftChange({ ...draft, hiddenLines });
  const [expanded, setExpanded] = useState(false);
  const [result, setResult] = useState<{
    version: string;
    projection: DrawingProjectionBook;
  } | null>(null);
  const [pageIndex, setPageIndex] = useState(0);
  const [zoom, setZoom] = useState(100);
  const [placing, setPlacing] = useState(false);
  const [anchor, setAnchor] = useState({ x: 0.5, y: 0.5 });
  const [calloutText, setCalloutText] = useState('');
  const projectionKey = JSON.stringify([mesh?.version, sectionAxis, sectionRatio]);
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  useEffect(() => {
    if (expanded && active) dialogRef.current?.showModal();
  }, [expanded, active]);
  const [busy, setBusy] = useState(false),
    [exporting, setExporting] = useState(false),
    [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!active || !mesh || result?.version === projectionKey) {
      setBusy(false);
      return;
    }
    if (mesh.triangles.length / 3 > MAX_DRAWING_TRIANGLES) {
      setError(
        'Drawing limit: 50,000 triangles; simplify the model / 图纸投影最多支持 5 万三角面，请先简化模型'
      );
      setBusy(false);
      return;
    }
    setBusy(true);
    setError(null);
    const fail = (message: string) => {
      setError(message);
      setBusy(false);
    };
    try {
      const worker = new Worker(
        new URL('../services/production/drawing.worker.ts', import.meta.url),
        { type: 'module' }
      );
      return startProductionJob<DrawingProjectionBook>(
        worker,
        { mesh, bodies, axis: sectionAxis, ratio: sectionRatio },
        (projection) => {
          setResult({ version: projectionKey, projection });
          setBusy(false);
        },
        fail
      );
    } catch (e) {
      fail(e instanceof Error ? e.message : String(e));
    }
  }, [active, mesh, bodies, sectionAxis, sectionRatio, projectionKey, result?.version]);
  const document = useMemo(() => {
    if (!mesh || !result || result.version !== projectionKey) return null;
    const options: DrawingSheetOptions = {
      ...draft,
      primaryView: undefined,
      title,
      partNumber,
      revision,
      notes,
      hiddenLines,
      locale: locale === 'en' ? 'en' : 'zh',
      manufacturing: settings,
      bomStatus: bomConfirmed ? 'confirmed' : 'unconfirmed',
      modelCenter: mesh.min.map((v, i) => (v + mesh.max[i]) / 2),
    };
    const pages = makeDrawingBook(result.projection, draft, options, rows);
    return { svg: pages[0].svg, options, pages };
  }, [
    mesh,
    result,
    projectionKey,
    draft,
    title,
    partNumber,
    revision,
    notes,
    hiddenLines,
    locale,
    settings,
    rows,
    bomConfirmed,
  ]);
  const current = document?.pages[Math.min(pageIndex, document.pages.length - 1)];
  const geometryKey = result?.projection.geometryKey;
  const bound = draft.geometryKey === geometryKey;
  const patchBound = (patch: Partial<DrawingDraft>) =>
    onDraftChange({
      ...draft,
      ...(bound ? {} : { callouts: [], details: [], partMappings: {} }),
      geometryKey,
      ...patch,
    });
  const editable =
    current && (current.kind === 'part' || current.kind === 'assembly') && current.view !== 'iso';
  const currentCallouts = (bound ? (draft.callouts ?? []) : []).filter(
    (c) => c.body === current?.body && c.view === current?.view
  );
  const selectedProjection = result?.projection.subjects
    .find((s) => s.body === current?.body)
    ?.views.find((v) => v.name === current?.view);
  const anchorExtent = {
    x: selectedProjection ? selectedProjection.max[0] - selectedProjection.min[0] : 1,
    y: selectedProjection ? selectedProjection.max[1] - selectedProjection.min[1] : 1,
  };
  const addCallout = () => {
    if (!current || !editable || !calloutText.trim()) return;
    patchBound({
      callouts: [
        ...(bound ? (draft.callouts ?? []) : []),
        {
          id: crypto.randomUUID(),
          body: current.body,
          view: current.view as 'front' | 'top' | 'right',
          ...anchor,
          text: calloutText.trim(),
          kind: current.body === -1 ? 'fit' : 'machining',
        },
      ],
    });
    setCalloutText('');
    setPlacing(false);
  };
  useEffect(() => {
    onDocument(document);
    return () => onDocument(null);
  }, [document, onDocument]);
  const download = async (format: 'pdf' | 'png' | 'svg' | 'zip') => {
    if (!document || !current || !revision.trim()) return;
    setExporting(true);
    setError(null);
    try {
      const data =
        format === 'svg'
          ? current.svg
          : format === 'pdf'
            ? await exportDrawingPdf(document.pages.map((page) => page.svg))
            : format === 'zip'
              ? zipSync(
                  Object.fromEntries(
                    document.pages.map((page, i) => [
                      `${String(i + 1).padStart(3, '0')}-${page.id}.svg`,
                      strToU8(page.svg),
                    ])
                  )
                )
              : (await rasterizeDrawing(current.svg, 'png')).bytes;
      await exportFile(`drawing.${format}`, data);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setExporting(false);
    }
  };
  const image = current ? (
    <img
      className="production-drawing"
      alt={text('多视图工程图预览', 'Multi-view engineering drawing preview')}
      src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(current.svg)}`}
    />
  ) : null;
  const pageControls = (
    <div className="production-drawing-controls">
      <label className="production-field">
        <span>{text('图册页面', 'Drawing page')}</span>
        <select
          value={current?.id ?? ''}
          onChange={(e) => {
            setPageIndex(document?.pages.findIndex((p) => p.id === e.target.value) ?? 0);
            setPlacing(false);
          }}
        >
          {document?.pages.map((p, i) => (
            <option key={p.id} value={p.id}>
              {i + 1}. {p.title}
            </option>
          ))}
        </select>
      </label>
      <label className="production-field">
        <span>{text('预览缩放', 'Preview zoom')}</span>
        <select value={zoom} onChange={(e) => setZoom(Number(e.target.value))}>
          {[100, 150, 200, 300, 400].map((value) => (
            <option key={value} value={value}>
              {value === 100 ? text('适合窗口', 'Fit page') : `${value}%`}
            </option>
          ))}
        </select>
      </label>
    </div>
  );
  const preview = (
    <div className="production-drawing-viewport" data-fit={zoom === 100}>
      <div style={{ width: zoom === 100 ? undefined : `${zoom}%` }}>
        {placing && editable ? (
          <Button
            type="button"
            className="production-drawing-pick"
            variant="ghost"
            style={{ padding: 0, border: 0, height: 'auto', display: 'block' }}
            aria-label={text('点击图纸选择引线位置', 'Pick leader position on drawing')}
            onClick={(e) => {
              const subject = result?.projection.subjects.find((s) => s.body === current?.body);
              const view = subject?.views.find((v) => v.name === current?.view);
              if (!view) return;
              const bounds = e.currentTarget.getBoundingClientRect();
              const layout = drawingViewLayout(view);
              const x =
                (((e.clientX - bounds.left) / bounds.width) * 420 - layout.x) /
                (layout.width * layout.scale);
              const y =
                1 -
                (((e.clientY - bounds.top) / bounds.height) * 297 - layout.y) /
                  (layout.height * layout.scale);
              if (x >= 0 && x <= 1 && y >= 0 && y <= 1) {
                setAnchor({ x, y });
                setPlacing(false);
              }
            }}
          >
            {image}
          </Button>
        ) : (
          image
        )}
      </div>
    </div>
  );
  return (
    <section
      className="production-section"
      style={{ display: active ? undefined : 'none' }}
      data-testid="production-drawing-sheet"
    >
      <h3>{text('INNOSTUDIO · A3 工程图', 'INNOSTUDIO · A3 engineering drawing')}</h3>
      <p role="status" data-testid="drawing-bom-status" className="production-hint">
        {bomConfirmed
          ? text(
              '使用已确认 BOM：图册附完整物料清单，零件图材料按关联 BOM 填写。',
              'Using confirmed BOM: the drawing book includes the full material schedule; part materials follow their BOM mapping.'
            )
          : text(
              'BOM 材料未确认。图纸材料栏显示“材料未确认”，请返回 BOM 核对并确认。',
              'BOM materials are unconfirmed. Drawings show “Material unconfirmed”; review and confirm the BOM first.'
            )}
      </p>
      {onReviewBom && (
        <Button variant="secondary" onClick={onReviewBom}>
          {text('返回 BOM 核对', 'Review BOM')}
        </Button>
      )}
      <p className="production-hint">
        {text(
          '首页为模型三视图汇总，后续主视图、辅助视图、断面与局部图分页表达。自动主视方向依据可见面积选择，可按加工或工作位置调整。',
          'The first sheet summarizes the model in three aligned views, followed by separate primary, supporting, section and detail sheets. Auto orientation favors a broad visible face; override it for the machining or working position.'
        )}
      </p>
      <div className="production-grid">
        <label className="production-field">
          <span>{text('图纸名称', 'Drawing title')}</span>
          <Input value={title} onChange={(e) => setTitle(e.target.value)} />
        </label>
        <label className="production-field">
          <span>{text('图号 / 零件号', 'Drawing part number')}</span>
          <Input value={partNumber} onChange={(e) => setPartNumber(e.target.value)} />
        </label>
      </div>
      <label className="production-field">
        <span>{text('主视方向', 'Primary view')}</span>
        <select
          value={draft.primaryView ?? 'auto'}
          onChange={(e) =>
            onDraftChange({ ...draft, primaryView: e.target.value as DrawingDraft['primaryView'] })
          }
        >
          <option value="auto">{text('自动 · 可见面积', 'Auto · visible area')}</option>
          <option value="front">{text('正视 XZ', 'Front XZ')}</option>
          <option value="top">{text('俯视 XY', 'Top XY')}</option>
          <option value="right">{text('右视 YZ', 'Right YZ')}</option>
        </select>
      </label>
      <details>
        <summary>{text('标题栏与签审信息', 'Title block and sign-off')}</summary>
        <div className="production-grid">
          {(
            [
              ['quantity', '图纸数量', 'Drawing quantity'],
              ['changeDescription', '修订说明', 'Revision description'],
              ['drawnBy', '设计 / 制图', 'Drawn by'],
              ['drawnDate', '设计日期', 'Drawing date'],
              ['checkedBy', '审核人', 'Checked by'],
              ['checkedDate', '审核日期', 'Check date'],
              ['approvedBy', '批准人', 'Approved by'],
              ['approvedDate', '批准日期', 'Approval date'],
            ] as const
          ).map(([key, zh, en]) => (
            <label key={key} className="production-field">
              <span>{text(zh, en)}</span>
              <Input
                value={draft[key]}
                maxLength={120}
                onChange={(e) => onDraftChange({ ...draft, [key]: e.target.value })}
              />
            </label>
          ))}
        </div>
        <p className="production-hint">
          {text(
            '签审栏为手工记录；图纸数量为零件数量，物料清单数量为采购或备料数量。公差表为参考值，适用公差以制造工艺中填写的要求为准。',
            'Sign-offs are manual records. Drawing quantity counts parts; material schedule quantities describe procurement or stock. Authored manufacturing tolerances govern.'
          )}
        </p>
      </details>
      <label className="production-field">
        <span>{text('补充技术要求', 'Additional technical requirements')}</span>
        <textarea rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} />
      </label>
      <label className="production-hint">
        <input
          type="checkbox"
          checked={draft.autoFeatures !== false}
          onChange={(e) => onDraftChange({ ...draft, autoFeatures: e.target.checked })}
        />{' '}
        {text(
          '自动标注孔径、孔位、规则孔距与圆柱段尺寸',
          'Auto-dimension bores, centres, patterns and cylindrical lengths'
        )}
      </label>
      <label className="production-hint">
        <input
          type="checkbox"
          checked={hiddenLines}
          onChange={(e) => setHiddenLines(e.target.checked)}
        />{' '}
        {text('显示隐藏线', 'Show hidden lines')}
      </label>
      {busy ? (
        <p role="status">{text('正在生成投影图纸…', 'Generating drawing projections…')}</p>
      ) : null}
      {error ? (
        <p role="alert" className="production-error">
          {error}
        </p>
      ) : null}
      {pageControls}
      {current && current.body >= 0 && current.kind !== 'overview' ? (
        <label className="production-field">
          <span>{text('当前零件关联 BOM', 'BOM for current part')}</span>
          <select
            value={bound ? (draft.partMappings?.[String(current.body)] ?? '') : ''}
            onChange={(e) =>
              patchBound({
                partMappings: {
                  ...(bound ? draft.partMappings : {}),
                  [String(current.body)]: e.target.value,
                },
              })
            }
          >
            <option value="">
              {text('未关联 · 请确认实体与零件对应关系', 'Unassigned · confirm solid identity')}
            </option>
            {rows.map((row) => (
              <option key={row.id} value={row.id}>
                {row.partNumber} · {row.name}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      {!bound && ((draft.callouts?.length ?? 0) || Object.keys(draft.partMappings ?? {}).length) ? (
        <p role="status" className="production-hint">
          {text(
            '模型几何已变化，旧引线与 BOM 关联已停用，请重新定位和关联。',
            'Geometry changed. Old leaders and BOM mappings are inactive; locate and map them again.'
          )}
        </p>
      ) : null}
      {preview}
      {editable ? (
        <details>
          <summary>{text('引线标注与局部放大', 'Leaders and detail view')}</summary>
          <p className="production-hint">
            {current?.body === -1
              ? text(
                  '装配页仅填写配合尺寸和装配说明。',
                  'Use assembly sheets only for mating dimensions and assembly instructions.'
                )
              : text(
                  '可补充自动尺寸以外的螺纹、倒角、配合及工艺要求，例如“6-M4，PCD 40 均布”。引线坐标从图中左下基准 O 起算。',
                  'Supplement automatic dimensions with designed threads, chamfers, fits and process notes, e.g. “6-M4, equally spaced on PCD 40”. Leader coordinates use lower-left datum O.'
                )}
          </p>
          <div className="production-grid">
            {(['x', 'y'] as const).map((axis) => (
              <label key={axis} className="production-field">
                <span>
                  {text('引线距基准 O', 'Leader from datum O')} {axis.toUpperCase()} · mm
                </span>
                <Input
                  type="number"
                  min={0}
                  max={anchorExtent[axis]}
                  step={0.01}
                  value={Number((anchor[axis] * anchorExtent[axis]).toFixed(3))}
                  onChange={(e) =>
                    setAnchor({
                      ...anchor,
                      [axis]: Math.min(
                        1,
                        Math.max(0, Number(e.target.value) / (anchorExtent[axis] || 1))
                      ),
                    })
                  }
                />
              </label>
            ))}
          </div>
          <Button
            variant="secondary"
            onClick={() => {
              setPlacing(!placing);
              setExpanded(true);
            }}
          >
            {placing
              ? text('取消定位', 'Cancel positioning')
              : text('在图上定位', 'Locate on drawing')}
          </Button>
          <label className="production-field">
            <span>{text('引线说明', 'Leader note')}</span>
            <Input
              maxLength={120}
              value={calloutText}
              onChange={(e) => setCalloutText(e.target.value)}
            />
          </label>
          <Button
            disabled={!calloutText.trim() || (draft.callouts?.length ?? 0) >= 200}
            onClick={addCallout}
          >
            {text('添加引线', 'Add leader')}
          </Button>
          {currentCallouts.map((c) => (
            <div className="production-callout-row" key={c.id}>
              <Input
                aria-label={text('编辑引线', 'Edit leader')}
                value={c.text}
                maxLength={120}
                onChange={(e) =>
                  patchBound({
                    callouts: draft.callouts?.map((item) =>
                      item.id === c.id ? { ...item, text: e.target.value } : item
                    ),
                  })
                }
              />
              <Button
                variant="secondary"
                onClick={() =>
                  patchBound({ callouts: draft.callouts?.filter((item) => item.id !== c.id) })
                }
              >
                {text('删除', 'Remove')}
              </Button>
            </div>
          ))}
          {current && current.body >= 0 && current.kind !== 'overview' ? (
            <div className="production-actions">
              <Button
                variant="secondary"
                onClick={() =>
                  patchBound({
                    details: [
                      ...(bound ? (draft.details ?? []) : []).filter(
                        (d) => d.body !== current.body
                      ),
                      {
                        body: current.body,
                        view: current.view as 'front' | 'top' | 'right',
                        ...anchor,
                        span: 0.3,
                      },
                    ],
                  })
                }
              >
                {text('为当前位置生成局部图 B', 'Create detail B at this position')}
              </Button>
              <Button
                variant="secondary"
                disabled={!bound || !draft.details?.some((d) => d.body === current.body)}
                onClick={() =>
                  patchBound({ details: draft.details?.filter((d) => d.body !== current.body) })
                }
              >
                {text('移除局部图', 'Remove detail')}
              </Button>
            </div>
          ) : null}
        </details>
      ) : null}
      <p className="production-hint">
        {text(
          '每个可分离实体生成独立零件页。已融合或接触成一体的零件需在源模型中拆开；空腔不会另算零件。未关联 BOM 的零件材料单独标为待确认。',
          'Each separable solid receives part sheets. Separate fused or touching parts in the source model; cavities are not extra parts. Unmapped assembly parts keep material TBC.'
        )}
      </p>
      <div className="production-actions">
        <Button disabled={!document} variant="secondary" onClick={() => setExpanded(true)}>
          {text('放大图纸', 'Enlarge drawing')}
        </Button>
        {(['pdf', 'png', 'svg', 'zip'] as const).map((f) => (
          <Button
            key={f}
            disabled={!document || exporting || !revision.trim()}
            onClick={() => void download(f)}
          >
            {f === 'zip' ? text('整册 SVG', 'All SVGs') : f.toUpperCase()}
          </Button>
        ))}
      </div>
      <p className="production-hint">
        {text(
          'PDF 导出整册，PNG/SVG 导出当前页；整册 SVG 保存全部矢量页。A3、300 dpi。自动识别完整的主轴圆柱孔与外径，标出孔位、规则孔距及圆柱段长度；未识别特征、螺纹和公差可通过引线补全。',
          'PDF exports the entire book; PNG/SVG export the current sheet. All SVGs saves every vector page. A3 at 300 dpi. Complete axis-aligned cylinders receive diameters, centre locations, regular patterns and axial lengths. Add unrecognized features, threads and tolerances using leaders.'
        )}
      </p>
      {expanded && active && document ? (
        <dialog
          ref={dialogRef}
          onCancel={() => setExpanded(false)}
          className="production-sheet-modal"
          role="dialog"
          aria-modal="true"
          aria-label={text('工程图预览', 'Engineering drawing preview')}
          onKeyDown={(e) => {
            if (e.key === 'Escape') setExpanded(false);
          }}
        >
          <div className="production-sheet-modal-bar">
            <strong>{text('工程图预览 · A3', 'Engineering drawing · A3')}</strong>
            <Button autoFocus onClick={() => setExpanded(false)}>
              {text('关闭图纸预览', 'Close drawing preview')}
            </Button>
          </div>
          {pageControls}
          {placing ? (
            <p role="status">
              {text(
                '点击零件轮廓范围内选择引线或局部图的位置。',
                'Click inside the part bounds to locate a leader or detail.'
              )}
            </p>
          ) : null}
          {preview}
        </dialog>
      ) : null}
    </section>
  );
}
