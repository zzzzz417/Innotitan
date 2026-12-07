import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  TbChevronDown,
  TbCube,
  TbEyeOff,
  TbFileImport,
  TbTool,
  TbTrash,
  TbX,
} from 'react-icons/tb';
import {
  Button,
  IconButton,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from './ui';
import { useI18n } from '../i18n';
import { getPlatform } from '../platform';
import { useProjectStore } from '../stores/projectStore';
import { useAuthSession } from '../stores/authStore';
import { modelingScopeKey } from '../services/modeling/storage';
import { useReferenceAssets } from '../hooks/useReferenceAssets';
import { ASSET_LIMITS, UNIT_MM, type AssetUnit } from '../services/referenceAssets/types';
import { notifySuccess } from '../utils/notifications';
import './ImportModelControl.css';

/** A scope change unmounts the controls and cancels any pending file/worker operation. */
export function ImportModelControl({ onImported }: { onImported: () => void }) {
  const owner = useAuthSession()?.user.userId ?? null;
  const path = useProjectStore((state) => state.renderTargetPath);
  const scope = useProjectStore((state) => modelingScopeKey(state, state.renderTargetPath, owner));
  return (
    <ImportModelActions
      key={scope ?? 'no-model'}
      scope={scope}
      path={path}
      onImported={onImported}
    />
  );
}

function ImportModelActions({
  scope,
  path,
  onImported,
}: {
  scope: string | null;
  path: string | null;
  onImported: () => void;
}) {
  const { locale } = useI18n();
  const text = (zh: string, en: string) => (locale === 'en' ? en : zh);
  const workspace = useReferenceAssets(scope, path);
  const [open, setOpen] = useState(false);
  const [unit, setUnit] = useState<AssetUnit>('mm');
  const [selected, setSelected] = useState('');
  const [error, setError] = useState('');
  const [working, setWorking] = useState(false);
  const [activeSelect, setActiveSelect] = useState<'unit' | 'model' | null>(null);
  const [position, setPosition] = useState({ top: 48, right: 12 });
  const anchor = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const unitOptions = useRef<HTMLDivElement>(null);
  const modelOptions = useRef<HTMLDivElement>(null);
  const controller = useRef<AbortController | null>(null);
  const alive = useRef(true);
  const id = useId();
  const busy = working || workspace.busy;
  const item =
    workspace.document.items.find((item) => item.id === selected) ??
    workspace.document.items[workspace.document.items.length - 1];
  const record = item && workspace.document.records[item.id];

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      controller.current?.abort();
    };
  }, []);
  useEffect(() => {
    if (!open) return;
    const place = () => {
      const rect = anchor.current?.getBoundingClientRect();
      if (rect) {
        const width = Math.min(360, window.innerWidth - 16);
        setPosition({
          top: rect.bottom + 8,
          right: Math.max(
            8,
            Math.min(window.innerWidth - rect.right, window.innerWidth - width - 8)
          ),
        });
      }
    };
    const outside = (event: PointerEvent) => {
      if (
        !anchor.current?.contains(event.target as Node) &&
        !panel.current?.contains(event.target as Node) &&
        !unitOptions.current?.contains(event.target as Node) &&
        !modelOptions.current?.contains(event.target as Node)
      ) {
        setOpen(false);
        setActiveSelect(null);
      }
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        setOpen(false);
        toggle.current?.focus();
      }
    };
    place();
    panel.current?.focus();
    window.addEventListener('resize', place);
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('resize', place);
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', key);
    };
  }, [open]);

  const closeSelectOnEscape = (event: KeyboardEvent) => {
    // SelectContent is portaled outside the dialog. Escape dismisses only this inner layer.
    event.preventDefault();
    event.stopPropagation();
    setActiveSelect(null);
  };

  const run = async (operation: (signal: AbortSignal) => Promise<void>) => {
    if (controller.current || workspace.busy) return;
    const abort = new AbortController();
    controller.current = abort;
    setWorking(true);
    setError('');
    try {
      await operation(abort.signal);
    } catch (error) {
      if (alive.current && !abort.signal.aborted) {
        setError(error instanceof Error ? error.message : String(error));
        setOpen(true);
      }
    } finally {
      if (controller.current === abort) controller.current = null;
      if (alive.current) setWorking(false);
    }
  };
  const importFile = () =>
    run(async (signal) => {
      const file = await getPlatform().fileOpenBinary(
        [{ name: 'CAD model', extensions: ['stl', 'step', 'stp', '3mf', 'obj'] }],
        ASSET_LIMITS.sourceBytes
      );
      signal.throwIfAborted();
      if (!file) return;
      setOpen(true);
      const result = await workspace.importAsset(
        { name: file.name, bytes: file.data, unit },
        signal
      );
      signal.throwIfAborted();
      if (result.type === 'add') setSelected(result.record.id);
      onImported();
      notifySuccess(text('模型已导入', 'Model imported'), {
        description: text(
          '保留原位置；可在导入菜单中转换或移除。',
          'Original placement retained. Convert or remove it from the import menu.'
        ),
      });
    });

  return (
    <>
      <div className="import-model-control" ref={anchor}>
        <Button
          size="sm"
          disabled={!scope || !workspace.ready || busy}
          onClick={() => void importFile()}
          data-testid="import-model-button"
          aria-label={text('导入模型', 'Import model')}
          title={text(
            `导入 STL / OBJ（${unit}）、3MF / STEP（文件单位）`,
            `Import STL / OBJ (${unit}), 3MF / STEP (file units)`
          )}
        >
          <TbFileImport size={16} aria-hidden />
          <span className="workspace-header-optional-label">
            {text('导入模型', 'Import model')}
          </span>
        </Button>
        <Button
          ref={toggle}
          size="sm"
          disabled={!scope}
          onClick={() => setOpen((value) => !value)}
          aria-expanded={open}
          aria-controls={id}
          aria-haspopup="dialog"
          aria-label={text('管理导入模型', 'Manage imported models')}
          data-testid="import-model-menu-button"
        >
          {workspace.document.items.length || null}
          <TbChevronDown size={13} aria-hidden />
        </Button>
      </div>
      {open &&
        createPortal(
          <div
            ref={panel}
            id={id}
            role="dialog"
            tabIndex={-1}
            aria-label={text('导入模型', 'Import model')}
            className="import-model-menu"
            style={{ ...position, maxHeight: `calc(100dvh - ${position.top}px - 8px)` }}
            data-testid="import-model-menu"
          >
            <header className="import-model-menu__header">
              <div>
                <strong>
                  <TbFileImport size={17} aria-hidden />
                  {text('导入模型', 'Import model')}
                </strong>
                <p className="import-model-menu__hint">
                  {text('保留原位置与颜色。', 'Keep original placement and colors.')}
                </p>
              </div>
              <IconButton
                title={text('关闭导入面板', 'Close import panel')}
                onClick={() => {
                  setOpen(false);
                  toggle.current?.focus();
                }}
              >
                <TbX size={18} aria-hidden />
              </IconButton>
            </header>
            <div className="import-model-menu__settings">
              <div className="import-model-menu__unit">
                <label htmlFor={`${id}-unit`}>
                  {text('导入单位', 'Import units')}
                  <span>STL / OBJ</span>
                </label>
                <Select
                  value={unit}
                  disabled={busy}
                  onValueChange={(value) => setUnit(value as AssetUnit)}
                  open={activeSelect === 'unit'}
                  onOpenChange={(open) => setActiveSelect(open ? 'unit' : null)}
                >
                  <SelectTrigger
                    id={`${id}-unit`}
                    className="import-model-menu__unit-trigger"
                    aria-describedby={`${id}-unit-hint`}
                    data-testid="import-model-unit-select"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent
                    ref={unitOptions}
                    className="import-model-select__content"
                    onEscapeKeyDown={closeSelectOnEscape}
                  >
                    {Object.keys(UNIT_MM).map((value) => (
                      <SelectItem key={value} value={value}>
                        {value}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <p id={`${id}-unit-hint`} className="import-model-menu__hint">
                {text(
                  '仅用于下次导入。3MF / STEP 使用文件单位。',
                  'Applies to the next import. 3MF / STEP use file units.'
                )}
              </p>
            </div>
            {workspace.error && (
              <div role="alert" className="import-model-menu__error">
                <p>{workspace.error}</p>
                <Button size="sm" onClick={() => void workspace.reload()}>
                  {text('重试', 'Retry')}
                </Button>
              </div>
            )}
            {item && record ? (
              <section className="import-model-menu__models">
                <div className="import-model-menu__section-label">
                  <label htmlFor={`${id}-model`}>{text('已导入模型', 'Imported models')}</label>
                  <span className="import-model-menu__count">
                    {workspace.document.items.length}
                  </span>
                </div>
                <Select
                  value={item.id}
                  disabled={busy}
                  onValueChange={setSelected}
                  open={activeSelect === 'model'}
                  onOpenChange={(open) => setActiveSelect(open ? 'model' : null)}
                >
                  <SelectTrigger
                    id={`${id}-model`}
                    className="import-model-menu__model-trigger"
                    title={item.name}
                    data-testid="import-model-asset-select"
                    aria-describedby={`${id}-model-meta`}
                  >
                    <TbCube size={16} aria-hidden className="shrink-0" />
                    <SelectValue>{item.name}</SelectValue>
                  </SelectTrigger>
                  <SelectContent
                    ref={modelOptions}
                    className="import-model-select__content"
                    onEscapeKeyDown={closeSelectOnEscape}
                  >
                    {workspace.document.items.map((entry) => (
                      <SelectItem
                        key={entry.id}
                        value={entry.id}
                        textValue={entry.name}
                        title={entry.name}
                        className="import-model-select__option"
                      >
                        <span className="import-model-select__filename">{entry.name}</span>
                        {!entry.visible && (
                          <span className="import-model-select__status">
                            {text('原件已隐藏', 'Original hidden')}
                          </span>
                        )}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <div id={`${id}-model-meta`} className="import-model-menu__metadata">
                  <span>{record.parsed.format.toUpperCase()}</span>
                  <span>
                    {record.parsed.instances.length} {text('个原始实例', 'source instances')}
                  </span>
                  {!item.visible && (
                    <span className="import-model-menu__visibility">
                      <TbEyeOff size={13} aria-hidden />
                      {text('原件已隐藏', 'Original hidden')}
                    </span>
                  )}
                </div>
                <div className="import-model-menu__actions">
                  <Button
                    size="sm"
                    variant="primary"
                    className="import-model-menu__convert"
                    disabled={busy || !workspace.ready}
                    data-testid="import-model-convert"
                    onClick={() =>
                      void run(async (signal) => {
                        const result = await workspace.createMachiningCopy(item.id, signal);
                        notifySuccess(text('已创建加工副本', 'Machining copy created'), {
                          description: text(
                            `保留 ${result.summary.geometryGroups} 个独立零件。`,
                            `${result.summary.geometryGroups} independent parts retained.`
                          ),
                        });
                      })
                    }
                  >
                    <TbTool size={15} aria-hidden />
                    {text('转为可加工模型', 'Create machining copy')}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="import-model-menu__remove"
                    aria-label={text('移除导入模型', 'Remove imported model')}
                    disabled={busy}
                    data-testid="import-model-remove"
                    onClick={() =>
                      void run(async (signal) => {
                        await workspace.remove(item.id, signal);
                        if (alive.current) setSelected('');
                      })
                    }
                  >
                    <TbTrash size={15} aria-hidden />
                    {text('移除', 'Remove')}
                  </Button>
                </div>
                <div className="import-model-menu__notes">
                  <p>
                    {text(
                      '加工副本保留独立零件，单件多色表面以主色近似；原件信息完整保留。',
                      'Copies keep separate parts. Multi-color surfaces use their dominant color; originals retain all information.'
                    )}
                  </p>
                  <p>
                    {text(
                      '移除仅影响导入原件，不删除加工副本或磁盘文件。',
                      'Removal affects only the imported original, not machining copies or disk files.'
                    )}
                  </p>
                </div>
                {record.parsed.warnings.length > 0 && (
                  <details>
                    <summary>{text('文件解析说明', 'File reader notes')}</summary>
                    {record.parsed.warnings.map((warning, index) => (
                      <p key={index}>{warning}</p>
                    ))}
                  </details>
                )}
              </section>
            ) : (
              <div className="import-model-menu__empty">
                <TbCube size={22} aria-hidden />
                <strong>{text('尚未导入模型', 'No imported models')}</strong>
                <span>STL · OBJ · 3MF · STEP</span>
                <Button
                  size="sm"
                  disabled={!scope || !workspace.ready || busy}
                  onClick={() => void importFile()}
                >
                  <TbFileImport size={15} aria-hidden />
                  {text('选择模型文件', 'Choose model file')}
                </Button>
              </div>
            )}
            {busy && (
              <div role="status" className="import-model-menu__actions">
                {text('正在处理…', 'Working…')}
                <Button size="sm" onClick={() => controller.current?.abort()}>
                  {text('取消', 'Cancel')}
                </Button>
              </div>
            )}
            {error && (
              <p role="alert" className="import-model-menu__error">
                {error}
              </p>
            )}
          </div>,
          document.body
        )}
    </>
  );
}
