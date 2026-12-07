import { useCallback, useEffect, useRef, useState } from 'react';
import { useI18n } from '../i18n';
import { Button } from './ui';
import { getPlatform } from '../platform';
import { getProjectState } from '../stores/projectStore';
import { loadSettings } from '../stores/settingsStore';
import { getAuthSession } from '../stores/authStore';
import {
  buildProjectRenderInputs,
  loadConfiguredLibraryAssets,
} from '../services/projectRenderInputs';
import { generateRenderInputFingerprint } from '../services/renderService';
import { readModelingDraft, modelingScopeKey } from '../services/modeling/storage';
import { exportModelingReportHtml, isModelingReportStale } from '../services/modeling/report';
import { reviewModelingSource } from '../services/modeling/review';
import './ModelingReviewPanel.css';

export function ModelingReviewPanel({
  storageKey,
  filePath,
  exportFile,
}: {
  storageKey: string;
  filePath: string;
  exportFile: (name: string, data: string | Uint8Array) => Promise<void>;
}) {
  const { locale } = useI18n();
  const text = (zh: string, en: string) => (locale === 'en' ? en : zh);
  const alive = useRef(true);
  const controller = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState('');
  const isCurrent = useCallback(
    () =>
      alive.current &&
      modelingScopeKey(getProjectState(), filePath, getAuthSession()?.user.userId ?? null) ===
        storageKey,
    [filePath, storageKey]
  );
  const getInputs = useCallback(async () => {
    const state = getProjectState();
    if (modelingScopeKey(state, filePath, getAuthSession()?.user.userId ?? null) !== storageKey)
      throw new Error('Model/account context changed / 模型或账户上下文已变更');
    const platform = getPlatform();
    const library = loadSettings().library;
    const libraryKey = JSON.stringify(library);
    const assets = await loadConfiguredLibraryAssets(library, platform);
    const inputs = await buildProjectRenderInputs({
      state,
      renderTargetPath: filePath,
      ...assets,
      platform: state.projectRoot ? platform : undefined,
    });
    return {
      ...inputs,
      isCurrent: () => {
        const current = getProjectState();
        return (
          isCurrent() &&
          current.projectRoot === state.projectRoot &&
          current.contentVersion === state.contentVersion &&
          current.files[filePath]?.id === state.files[filePath]?.id &&
          JSON.stringify(loadSettings().library) === libraryKey
        );
      },
    };
  }, [filePath, storageKey, isCurrent]);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      controller.current?.abort();
    };
  }, []);

  const exportReport = async () => {
    if (controller.current || !isCurrent()) return;
    const abort = new AbortController();
    controller.current = abort;
    setBusy(true);
    setError(null);
    setStatus('');
    try {
      // Always regenerate from the current source; imported or older reports are never exported as current.
      const report = await reviewModelingSource(storageKey, getInputs, abort.signal);
      abort.signal.throwIfAborted();
      const latest = await getInputs();
      const fingerprint = await generateRenderInputFingerprint(latest.code, latest.renderOptions);
      abort.signal.throwIfAborted();
      if (
        !latest.isCurrent() ||
        isModelingReportStale(report, fingerprint, readModelingDraft(storageKey).specification)
      )
        throw new Error(
          text('模型刚刚发生了变化，请重新导出。', 'The model changed. Export again.')
        );
      await exportFile('model-report.html', exportModelingReportHtml(report, false));
      if (!abort.signal.aborted && isCurrent())
        setStatus(
          text('报告已生成，已请求保存 HTML 文件。', 'Report generated. HTML save requested.')
        );
    } catch (reason) {
      if (!abort.signal.aborted && isCurrent())
        setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (controller.current === abort) {
        controller.current = null;
        if (alive.current) setBusy(false);
      }
    }
  };
  const cancel = () => {
    controller.current?.abort();
    controller.current = null;
    setBusy(false);
    setStatus(text('已取消。', 'Cancelled.'));
  };
  return (
    <section
      className="modeling-review"
      data-testid="modeling-review-panel"
      aria-labelledby="model-report-title"
    >
      <h3 id="model-report-title">{text('模型报告', 'Model report')}</h3>
      <p className="production-hint">
        {text(
          '自动生成模型视图、尺寸与检查结果，保存为一份 HTML 报告。',
          'Generate model views, dimensions and check results in a single HTML report.'
        )}
      </p>
      <div className="modeling-actions">
        <Button
          variant="primary"
          onClick={() => void exportReport()}
          disabled={busy}
          data-testid="modeling-export-html"
        >
          {busy
            ? text('正在生成报告…', 'Generating report…')
            : text('导出 HTML 报告', 'Export HTML report')}
        </Button>
        {busy && (
          <Button variant="ghost" onClick={cancel}>
            {text('取消', 'Cancel')}
          </Button>
        )}
      </div>
      {error && (
        <p className="production-error" role="alert">
          {error}
        </p>
      )}
      <p role="status" aria-live="polite">
        {busy ? text('正在检查当前模型，请稍候。', 'Checking the current model…') : status}
      </p>
    </section>
  );
}
