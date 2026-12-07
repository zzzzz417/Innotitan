/**
 * OpenSCAD Customizer Panel
 *
 * Displays interactive controls for OpenSCAD customizer parameters
 * and updates the source code when values change.
 */

import { useMemo, useCallback, useState, useEffect, useRef, type HTMLAttributes } from 'react';
import type { RenderKind } from '../hooks/useOpenScad';
import { bucketCount, useAnalytics, type CustomizerAction } from '../analytics/runtime';
import { parseCustomizerParams } from '../utils/customizer/parser';
import { replaceParamValue } from '../utils/customizer/replaceParamValue';
import { isParserReady, onParserReady } from '../utils/formatter/parser';
import type {
  CustomizerParam,
  CustomizerTab,
  LocalizedCustomizerText,
  ParameterProminence,
} from '../utils/customizer/types';
import { t } from '../i18n';
import { ParameterControl } from './customizer/ParameterControl';
import { Button, IconButton, Text, Toggle } from './ui';
import {
  TbAdjustmentsHorizontal,
  TbCheck,
  TbCode,
  TbDownload,
  TbGripVertical,
  TbRefresh,
  TbSearch,
  TbSparkles,
  TbX,
} from 'react-icons/tb';
import { eventBus } from '../platform';
import { useSettings } from '../stores/settingsStore';

interface CustomizerPanelProps {
  code: string;
  baselineCode: string;
  presentation?: 'dock' | 'floating';
  onClose?: () => void;
  isCustomizerFirstMode?: boolean;
  previewKind?: RenderKind;
  previewAvailable?: boolean;
  isRendering?: boolean;
  hasRenderErrors?: boolean;
  renderReady?: boolean;
  onRefineWithAi?: () => void;
  onEditCode?: () => void;
  onDownloadStl?: () => void;
  isDownloadingStl?: boolean;
  onDownloadSvg?: () => void;
  isDownloadingSvg?: boolean;
  floatingDragHandleProps?: HTMLAttributes<HTMLDivElement> & {
    'data-testid'?: string;
  };
}

interface GroupedParams {
  id: string;
  name: string | null;
  params: CustomizerParam[];
}

const PROMINENCE_ORDER: Record<ParameterProminence, number> = {
  primary: 0,
  secondary: 1,
  advanced: 2,
};
const COMPACT_HEADER_ACTIONS_BREAKPOINT = 420;

function getParamKey(param: CustomizerParam): string {
  return `${param.line}:${param.name}`;
}

function groupParams(params: CustomizerParam[], showAdvanced: boolean): GroupedParams[] {
  const groups = new Map<string, GroupedParams>();

  for (const param of params) {
    if (param.prominence === 'advanced' && !showAdvanced) {
      continue;
    }

    const key = param.group?.trim() || '__default__';
    const existing = groups.get(key);

    if (existing) {
      existing.params.push(param);
      continue;
    }

    groups.set(key, {
      id: key,
      name: key === '__default__' ? null : key,
      params: [param],
    });
  }

  return Array.from(groups.values()).map((group) => ({
    ...group,
    params: [...group.params].sort((a, b) => {
      const aPriority = PROMINENCE_ORDER[a.prominence ?? 'secondary'];
      const bPriority = PROMINENCE_ORDER[b.prominence ?? 'secondary'];
      if (aPriority !== bPriority) return aPriority - bPriority;
      return a.line - b.line;
    }),
  }));
}

function isRedundantGroupName(tabName: string, groupName: string | null): boolean {
  if (!groupName) return true;
  return groupName.trim().toLowerCase() === tabName.trim().toLowerCase();
}

function resolveLocalizedText(
  localizedText: LocalizedCustomizerText | undefined,
  locale: string,
  fallback: string
): string {
  return localizedText?.[locale]?.trim() || localizedText?.en?.trim() || fallback;
}

function getTabDisplayName(tab: CustomizerTab, locale: string): string {
  return resolveLocalizedText(tab.localizedLabels, locale, tab.label?.trim() || tab.name);
}

function getParamSearchText(param: CustomizerParam): string {
  return [param.name, param.label, param.description, param.group, param.tab]
    .filter(Boolean)
    .join(' ')
    .toLocaleLowerCase();
}

function getDownloadDisabledReason({
  renderReady,
  isRendering,
  previewAvailable,
  hasRenderErrors,
}: {
  renderReady: boolean;
  isRendering: boolean;
  previewAvailable: boolean;
  hasRenderErrors: boolean;
}): string | null {
  if (!renderReady) return t('customizer.downloadReason.starting');
  if (isRendering) return t('customizer.downloadReason.rendering');
  if (hasRenderErrors) return t('customizer.downloadReason.hasErrors');
  if (!previewAvailable) return t('customizer.downloadReason.noPreview');
  return null;
}

function getCustomizerAnalyticsSummary(tabs: GroupedParams[] | { params: CustomizerParam[] }[]) {
  const params = tabs.flatMap((tab) => tab.params);
  const groupCount = tabs.reduce((count, tab) => count + groupParams(tab.params, true).length, 0);

  return {
    hasStudioMetadata: params.some((param) => param.source === 'hybrid'),
    hasAdvancedParameters: params.some((param) => param.prominence === 'advanced'),
    parameterCountBucket: bucketCount(params.length, [0, 1, 3, 8, 20]),
    groupCountBucket: bucketCount(groupCount, [1, 2, 4, 8]),
  };
}

function LoadingState() {
  return (
    <div className="p-4 space-y-3" aria-label={t('customizer.loading')}>
      {[0, 1, 2].map((block) => (
        <div
          key={block}
          className="rounded-xl p-4 space-y-3 animate-pulse"
          style={{
            backgroundColor: 'var(--bg-secondary)',
          }}
        >
          <div className="h-3 w-24 rounded" style={{ backgroundColor: 'var(--bg-tertiary)' }} />
          <div className="h-10 rounded-lg" style={{ backgroundColor: 'var(--bg-tertiary)' }} />
          <div className="h-2 w-32 rounded" style={{ backgroundColor: 'var(--bg-tertiary)' }} />
        </div>
      ))}
    </div>
  );
}

export function CustomizerPanel({
  code,
  baselineCode,
  presentation = 'dock',
  onClose,
  isCustomizerFirstMode = false,
  previewKind,
  previewAvailable = false,
  isRendering = false,
  hasRenderErrors = false,
  renderReady = false,
  onRefineWithAi,
  onEditCode,
  onDownloadStl,
  isDownloadingStl = false,
  onDownloadSvg,
  isDownloadingSvg = false,
  floatingDragHandleProps,
}: CustomizerPanelProps) {
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [parserReady, setParserReady] = useState(isParserReady);
  const headerRef = useRef<HTMLDivElement | null>(null);
  const [headerWidth, setHeaderWidth] = useState(0);
  const analytics = useAnalytics();
  const [settings] = useSettings();
  const lastRenderedSignatureRef = useRef<string | null>(null);

  useEffect(() => {
    if (parserReady) return;
    return onParserReady(() => setParserReady(true));
  }, [parserReady]);

  useEffect(() => {
    const element = headerRef.current;
    if (!element) {
      return;
    }

    const updateWidth = () => {
      setHeaderWidth(element.getBoundingClientRect().width);
    };

    updateWidth();

    if (typeof ResizeObserver === 'undefined') {
      return;
    }

    const observer = new ResizeObserver(() => {
      updateWidth();
    });
    observer.observe(element);

    return () => {
      observer.disconnect();
    };
  }, []);

  const tabs = useMemo(() => {
    if (!parserReady) return [];
    try {
      return parseCustomizerParams(code);
    } catch (err) {
      console.error('[Customizer] Failed to parse parameters:', err);
      return [];
    }
  }, [code, parserReady]);

  // Parse baseline parameters for dirty comparison and reset values.
  // This is purely derived from baselineCode — no refs or effects needed.
  const baselineParams = useMemo(() => {
    if (!parserReady) return new Map<string, string>();
    try {
      return new Map(
        parseCustomizerParams(baselineCode)
          .flatMap((tab) => tab.params)
          .map((p) => [getParamKey(p), p.rawValue])
      );
    } catch {
      return new Map<string, string>();
    }
  }, [baselineCode, parserReady]);

  const advancedParamCount = useMemo(
    () =>
      tabs.reduce(
        (count, tab) =>
          count + tab.params.filter((param) => param.prominence === 'advanced').length,
        0
      ),
    [tabs]
  );
  const groupedTabs = useMemo(() => {
    const normalizedSearch = searchQuery.trim().toLocaleLowerCase();

    return tabs
      .map((tab) => ({
        ...tab,
        params: normalizedSearch
          ? tab.params.filter((param) => getParamSearchText(param).includes(normalizedSearch))
          : tab.params,
      }))
      .map((tab) => ({
        ...tab,
        displayName: getTabDisplayName(tab, settings.appearance.locale),
        groups: groupParams(tab.params, presentation === 'floating' ? false : showAdvanced),
      }))
      .filter((tab) => tab.groups.length > 0);
  }, [presentation, searchQuery, settings.appearance.locale, showAdvanced, tabs]);
  const showTabHeaders =
    groupedTabs.length > 1 || groupedTabs.some((tab) => tab.name !== 'Parameters');
  const analyticsSummary = useMemo(() => getCustomizerAnalyticsSummary(tabs), [tabs]);
  const useCompactHeaderActions =
    isCustomizerFirstMode && headerWidth > 0 && headerWidth <= COMPACT_HEADER_ACTIONS_BREAKPOINT;

  const hasChanges = useMemo(() => {
    if (!baselineParams.size) return false;
    for (const tab of tabs) {
      for (const param of tab.params) {
        const baseline = baselineParams.get(getParamKey(param));
        if (baseline !== undefined && param.rawValue !== baseline) {
          return true;
        }
      }
    }
    return false;
  }, [tabs, baselineParams]);

  const handleResetDefaults = useCallback(() => {
    if (!baselineParams.size) return;

    // Collect all changed params and their baseline values
    const replacements: Array<{ param: CustomizerParam; baseline: string }> = [];
    for (const tab of tabs) {
      for (const param of tab.params) {
        const baseline = baselineParams.get(getParamKey(param));
        if (baseline === undefined || param.rawValue === baseline) continue;
        replacements.push({ param, baseline });
      }
    }

    if (!replacements.length) return;

    // Apply in descending offset order: editing from end-to-start ensures that
    // earlier byte positions remain valid after each replacement.
    replacements.sort((a, b) => (b.param.valueStartIndex ?? 0) - (a.param.valueStartIndex ?? 0));

    let newCode = code;
    for (const { param, baseline } of replacements) {
      newCode = replaceParamValue(newCode, param, baseline);
    }

    if (newCode !== code) {
      // Emit code-updated so the App handler writes to the render target path
      // and triggers a render. Do NOT call onChange (handleEditorChange) — it
      // writes to the active editor tab, which may differ from the render target.
      eventBus.emit('code-updated', { code: newCode, source: 'customizer' });
    }
  }, [code, tabs, baselineParams]);

  const handleResetParameter = useCallback(
    (param: CustomizerParam) => {
      const baseline = baselineParams.get(getParamKey(param));
      if (baseline === undefined || param.rawValue === baseline) {
        return;
      }

      const newCode = replaceParamValue(code, param, baseline);
      if (newCode !== code) {
        eventBus.emit('code-updated', { code: newCode, source: 'customizer' });
      }
    },
    [code, baselineParams]
  );

  const handleParameterChange = useCallback(
    (param: CustomizerParam, newValue: string | number | boolean | number[]) => {
      let formattedValue: string;

      if (typeof newValue === 'boolean') {
        formattedValue = String(newValue);
      } else if (Array.isArray(newValue)) {
        formattedValue = `[${newValue.join(', ')}]`;
      } else if (typeof newValue === 'string') {
        if (param.rawValue.startsWith('"') || param.rawValue.startsWith("'")) {
          formattedValue = JSON.stringify(newValue);
        } else {
          formattedValue = newValue;
        }
      } else {
        formattedValue = String(newValue);
      }

      const newCode = replaceParamValue(code, param, formattedValue);

      if (newCode !== code) {
        eventBus.emit('code-updated', { code: newCode, source: 'customizer' });
      } else {
        console.warn('[Customizer] Failed to update parameter:', param.name);
      }
    },
    [code]
  );

  const downloadDisabledReason = getDownloadDisabledReason({
    renderReady,
    isRendering,
    previewAvailable,
    hasRenderErrors,
  });

  useEffect(() => {
    if (!parserReady || tabs.length === 0) {
      lastRenderedSignatureRef.current = null;
      return;
    }

    const renderSignature = `${baselineCode}\n---\n${code}`;
    if (lastRenderedSignatureRef.current === renderSignature) {
      return;
    }

    lastRenderedSignatureRef.current = renderSignature;
    analytics.track('customizer rendered', {
      layout_preset: settings.ui.defaultLayoutPreset,
      parameter_count_bucket: analyticsSummary.parameterCountBucket,
      group_count_bucket: analyticsSummary.groupCountBucket,
      has_studio_metadata: analyticsSummary.hasStudioMetadata,
      has_advanced_parameters: analyticsSummary.hasAdvancedParameters,
    });
  }, [
    analytics,
    analyticsSummary,
    baselineCode,
    code,
    parserReady,
    settings.ui.defaultLayoutPreset,
    tabs.length,
  ]);

  const trackCustomizerAction = useCallback(
    (action: CustomizerAction) => {
      analytics.track('customizer action clicked', {
        action,
        layout_preset: settings.ui.defaultLayoutPreset,
        has_studio_metadata: analyticsSummary.hasStudioMetadata,
        parameter_count_bucket: analyticsSummary.parameterCountBucket,
      });
    },
    [
      analytics,
      analyticsSummary.hasStudioMetadata,
      analyticsSummary.parameterCountBucket,
      settings.ui.defaultLayoutPreset,
    ]
  );

  const handleRefineWithAi = useCallback(() => {
    trackCustomizerAction('open_ai_refine');
    onRefineWithAi?.();
  }, [onRefineWithAi, trackCustomizerAction]);

  const handleEditCode = useCallback(() => {
    trackCustomizerAction('open_editor');
    onEditCode?.();
  }, [onEditCode, trackCustomizerAction]);

  const handleDownloadSvg = useCallback(() => {
    trackCustomizerAction('open_export');
    onDownloadSvg?.();
  }, [onDownloadSvg, trackCustomizerAction]);

  const handleDownloadStl = useCallback(() => {
    trackCustomizerAction('open_export');
    onDownloadStl?.();
  }, [onDownloadStl, trackCustomizerAction]);

  const { className: floatingDragHandleClassName = '', ...floatingDragHandleAttributes } =
    floatingDragHandleProps ?? {};

  const floatingHeader =
    presentation === 'floating' ? (
      <div
        className="customizer-floating-header shrink-0 border-b px-4 pb-3 pt-4"
        style={{
          backgroundColor: 'color-mix(in srgb, var(--bg-elevated) 55%, transparent)',
          borderColor: 'var(--border-subtle)',
        }}
      >
        <div className="mb-3 flex items-center justify-between gap-3">
          <div
            {...floatingDragHandleAttributes}
            className={`flex min-w-0 flex-1 items-center gap-2 ${floatingDragHandleClassName}`}
          >
            <TbGripVertical
              size={17}
              className="shrink-0"
              style={{ color: 'var(--text-tertiary)' }}
              aria-hidden="true"
            />
            <div className="min-w-0">
              <Text variant="section-heading" as="h2">
                参数
              </Text>
              <Text variant="caption" color="tertiary" className="mt-0.5">
                调整后自动更新模型
              </Text>
            </div>
          </div>
          <IconButton
            type="button"
            variant="toolbar"
            size="sm"
            onClick={onClose}
            title="收起参数"
            aria-label="收起参数"
            data-testid="customizer-close-button"
          >
            <TbX size={16} />
          </IconButton>
        </div>
        <label
          className="customizer-floating-search flex h-9 items-center gap-2 border px-3"
          style={{
            backgroundColor: 'var(--bg-primary)',
            borderColor: 'var(--border-primary)',
            borderRadius: 'var(--radius-md)',
            color: 'var(--text-tertiary)',
          }}
        >
          <TbSearch size={15} className="shrink-0" />
          <input
            type="search"
            value={searchQuery}
            onChange={(event) => setSearchQuery(event.target.value)}
            placeholder="搜索参数"
            aria-label="搜索参数"
            className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-[var(--text-tertiary)]"
            style={{ color: 'var(--text-primary)' }}
          />
        </label>
      </div>
    ) : null;

  if (!parserReady) {
    return (
      <div
        className="flex h-full flex-col overflow-hidden"
        style={{
          backgroundColor: presentation === 'floating' ? 'transparent' : 'var(--bg-primary)',
        }}
      >
        {floatingHeader}
        <div className="min-h-0 flex-1 overflow-y-auto">
          <LoadingState />
        </div>
      </div>
    );
  }

  if (tabs.length === 0) {
    return (
      <div
        className="flex h-full flex-col overflow-hidden"
        style={{
          backgroundColor: presentation === 'floating' ? 'transparent' : 'var(--bg-primary)',
        }}
        data-testid="customizer-empty-state"
      >
        {floatingHeader}
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-5 p-6">
          <div className="flex max-w-[220px] flex-col items-center gap-3 text-center">
            <div
              className="flex h-11 w-11 items-center justify-center"
              style={{
                backgroundColor: 'var(--bg-secondary)',
                borderRadius: 'var(--radius-lg)',
                color: 'var(--accent-primary)',
              }}
            >
              <TbAdjustmentsHorizontal size={22} />
            </div>
            <div className="space-y-1.5">
              <Text variant="section-heading" as="h2" className="leading-snug">
                {t('customizer.noParametersTitle')}
              </Text>
              <Text variant="caption" className="leading-relaxed">
                {t('customizer.noParametersDescription')}
              </Text>
            </div>
          </div>

          <div className="flex w-full max-w-[200px] flex-col gap-2">
            <Button
              type="button"
              variant="primary"
              onClick={handleRefineWithAi}
              className="inline-flex w-full items-center justify-center gap-1.5 text-xs"
              data-testid="customizer-refine-button"
            >
              <TbSparkles size={13} />
              {t('customizer.refineWithAi')}
            </Button>
            {presentation !== 'floating' && onEditCode && (
              <Button
                type="button"
                variant="secondary"
                onClick={handleEditCode}
                className="inline-flex w-full items-center justify-center gap-1.5 text-xs"
              >
                <TbCode size={13} />
                {t('customizer.editCode')}
              </Button>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      className="flex h-full flex-col overflow-hidden"
      style={{
        backgroundColor: presentation === 'floating' ? 'transparent' : 'var(--bg-primary)',
      }}
    >
      <div
        ref={headerRef}
        className={
          presentation === 'floating'
            ? 'shrink-0'
            : 'sticky top-0 z-10 shrink-0 border-b backdrop-blur'
        }
        style={
          presentation === 'floating'
            ? undefined
            : {
                backgroundColor: 'color-mix(in srgb, var(--bg-primary) 92%, transparent)',
                borderColor: 'var(--border-primary)',
              }
        }
      >
        {presentation === 'floating' ? (
          floatingHeader
        ) : isCustomizerFirstMode ? (
          <div className="px-4 py-2 space-y-1">
            <div className="flex items-center gap-2">
              <Text variant="section-heading" as="h2" className="flex-shrink-0">
                {t('customizer.title')}
              </Text>
              {advancedParamCount > 0 && (
                <div
                  className="flex items-center gap-1.5 text-xs"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  <Toggle
                    checked={showAdvanced}
                    onChange={setShowAdvanced}
                    aria-label={t('customizer.showAdvancedControls')}
                  />
                  <span>{t('customizer.advanced')}</span>
                </div>
              )}
              <div className="flex items-center gap-1.5 ml-auto">
                {useCompactHeaderActions ? (
                  <IconButton
                    variant="toolbar"
                    size="md"
                    onClick={handleRefineWithAi}
                    title={t('customizer.refineWithAi')}
                    aria-label={t('customizer.refineWithAi')}
                    tooltipSide="bottom"
                    data-testid="customizer-refine-button"
                  >
                    <TbSparkles size={14} />
                  </IconButton>
                ) : (
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={handleRefineWithAi}
                    className="inline-flex items-center gap-1"
                    data-testid="customizer-refine-button"
                    aria-label={t('customizer.refineWithAi')}
                  >
                    <TbSparkles size={12} />
                    {t('customizer.refineWithAi')}
                  </Button>
                )}
                {previewKind === 'svg' ? (
                  useCompactHeaderActions ? (
                    <IconButton
                      variant="toolbar"
                      size="md"
                      onClick={handleDownloadSvg}
                      disabled={Boolean(downloadDisabledReason) || isDownloadingSvg}
                      title={t('customizer.downloadSvg')}
                      aria-label={t('customizer.downloadSvg')}
                      tooltipSide="bottom"
                      data-testid="customizer-download-button"
                    >
                      {isDownloadingSvg ? (
                        <svg
                          className="animate-spin"
                          style={{ width: 14, height: 14 }}
                          xmlns="http://www.w3.org/2000/svg"
                          fill="none"
                          viewBox="0 0 24 24"
                        >
                          <circle
                            className="opacity-25"
                            cx="12"
                            cy="12"
                            r="10"
                            stroke="currentColor"
                            strokeWidth="4"
                          />
                          <path
                            className="opacity-75"
                            fill="currentColor"
                            d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"
                          />
                        </svg>
                      ) : (
                        <TbDownload size={14} />
                      )}
                    </IconButton>
                  ) : (
                    <Button
                      type="button"
                      size="sm"
                      onClick={handleDownloadSvg}
                      disabled={Boolean(downloadDisabledReason) || isDownloadingSvg}
                      className="inline-flex items-center gap-1"
                      data-testid="customizer-download-button"
                      aria-label={t('customizer.downloadSvg')}
                    >
                      {isDownloadingSvg ? (
                        <svg
                          className="animate-spin"
                          style={{ width: 12, height: 12 }}
                          xmlns="http://www.w3.org/2000/svg"
                          fill="none"
                          viewBox="0 0 24 24"
                        >
                          <circle
                            className="opacity-25"
                            cx="12"
                            cy="12"
                            r="10"
                            stroke="currentColor"
                            strokeWidth="4"
                          />
                          <path
                            className="opacity-75"
                            fill="currentColor"
                            d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"
                          />
                        </svg>
                      ) : (
                        <TbDownload size={12} />
                      )}
                      {t('customizer.downloadSvg')}
                    </Button>
                  )
                ) : useCompactHeaderActions ? (
                  <IconButton
                    variant="toolbar"
                    size="md"
                    onClick={handleDownloadStl}
                    disabled={Boolean(downloadDisabledReason) || isDownloadingStl}
                    title={t('customizer.downloadStl')}
                    aria-label={t('customizer.downloadStl')}
                    tooltipSide="bottom"
                    data-testid="customizer-download-button"
                  >
                    {isDownloadingStl ? (
                      <svg
                        className="animate-spin"
                        style={{ width: 14, height: 14 }}
                        xmlns="http://www.w3.org/2000/svg"
                        fill="none"
                        viewBox="0 0 24 24"
                      >
                        <circle
                          className="opacity-25"
                          cx="12"
                          cy="12"
                          r="10"
                          stroke="currentColor"
                          strokeWidth="4"
                        />
                        <path
                          className="opacity-75"
                          fill="currentColor"
                          d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"
                        />
                      </svg>
                    ) : (
                      <TbDownload size={14} />
                    )}
                  </IconButton>
                ) : (
                  <Button
                    type="button"
                    size="sm"
                    onClick={handleDownloadStl}
                    disabled={Boolean(downloadDisabledReason) || isDownloadingStl}
                    className="inline-flex items-center gap-1"
                    data-testid="customizer-download-button"
                    aria-label={t('customizer.downloadStl')}
                  >
                    {isDownloadingStl ? (
                      <svg
                        className="animate-spin"
                        style={{ width: 12, height: 12 }}
                        xmlns="http://www.w3.org/2000/svg"
                        fill="none"
                        viewBox="0 0 24 24"
                      >
                        <circle
                          className="opacity-25"
                          cx="12"
                          cy="12"
                          r="10"
                          stroke="currentColor"
                          strokeWidth="4"
                        />
                        <path
                          className="opacity-75"
                          fill="currentColor"
                          d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"
                        />
                      </svg>
                    ) : (
                      <TbDownload size={12} />
                    )}
                    {t('customizer.downloadStl')}
                  </Button>
                )}
                {useCompactHeaderActions ? (
                  <IconButton
                    variant="toolbar"
                    size="md"
                    onClick={handleResetDefaults}
                    disabled={!hasChanges}
                    title={t('customizer.restoreDefaults')}
                    aria-label={t('customizer.restoreDefaults')}
                    tooltipSide="bottom"
                  >
                    <TbRefresh size={14} />
                  </IconButton>
                ) : (
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={handleResetDefaults}
                    disabled={!hasChanges}
                    className="inline-flex items-center gap-1"
                    aria-label={t('customizer.restoreDefaults')}
                  >
                    <TbRefresh size={12} />
                    {t('customizer.restoreDefaults')}
                  </Button>
                )}
              </div>
            </div>
            {downloadDisabledReason && (
              <Text
                variant="caption"
                color={hasRenderErrors ? 'error' : 'tertiary'}
                data-testid="customizer-download-hint"
              >
                {downloadDisabledReason}
              </Text>
            )}
          </div>
        ) : (
          <div className="px-3 py-1.5 flex items-center justify-between gap-3">
            <Text variant="section-heading" as="h2">
              {t('customizer.title')}
            </Text>
            <div className="flex items-center gap-2">
              {advancedParamCount > 0 && (
                <div
                  className="flex items-center gap-2 text-xs"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  <Toggle
                    checked={showAdvanced}
                    onChange={setShowAdvanced}
                    aria-label={t('customizer.showAdvancedControls')}
                  />
                  <span>{t('customizer.advanced')}</span>
                </div>
              )}
              <Button
                type="button"
                variant="secondary"
                onClick={handleResetDefaults}
                disabled={!hasChanges}
                className="inline-flex items-center gap-1.5 text-xs"
              >
                <TbRefresh size={14} />
                {t('customizer.restoreDefaults')}
              </Button>
            </div>
          </div>
        )}
      </div>

      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
        {groupedTabs.length === 0 && searchQuery.trim() ? (
          <div className="flex h-40 items-center justify-center text-center">
            <Text variant="body" color="tertiary">
              没有找到匹配的参数
            </Text>
          </div>
        ) : null}
        {groupedTabs.map((tab) => (
          <section key={tab.name} className="space-y-3">
            {showTabHeaders && (
              <div className="flex items-center justify-between">
                <div>
                  <Text variant="overline">{tab.displayName}</Text>
                </div>
              </div>
            )}

            {tab.groups.map((group) =>
              (() => {
                const shouldFlattenGroup =
                  tab.groups.length === 1 && isRedundantGroupName(tab.name, group.name);

                if (shouldFlattenGroup) {
                  return (
                    <div key={`${tab.name}-${group.id}`} className="space-y-2">
                      {group.params.map((param) => {
                        const baseline = baselineParams.get(getParamKey(param));
                        const isDirty = baseline !== undefined && param.rawValue !== baseline;

                        return (
                          <ParameterControl
                            key={`${param.name}-${param.line}`}
                            param={param}
                            onChange={(newValue) => handleParameterChange(param, newValue)}
                            isDirty={isDirty}
                            onReset={isDirty ? () => handleResetParameter(param) : undefined}
                          />
                        );
                      })}
                    </div>
                  );
                }

                return (
                  <div
                    key={`${tab.name}-${group.id}`}
                    className="rounded-xl p-3"
                    style={{
                      backgroundColor: 'var(--bg-secondary)',
                    }}
                  >
                    {group.name && !isRedundantGroupName(tab.name, group.name) && (
                      <div className="mb-2">
                        <Text variant="overline" weight="medium" className="tracking-[0.08em]">
                          {group.name}
                        </Text>
                      </div>
                    )}

                    <div className="space-y-2">
                      {group.params.map((param) => {
                        const baseline = baselineParams.get(getParamKey(param));
                        const isDirty = baseline !== undefined && param.rawValue !== baseline;

                        return (
                          <ParameterControl
                            key={`${param.name}-${param.line}`}
                            param={param}
                            onChange={(newValue) => handleParameterChange(param, newValue)}
                            isDirty={isDirty}
                            onReset={isDirty ? () => handleResetParameter(param) : undefined}
                          />
                        );
                      })}
                    </div>
                  </div>
                );
              })()
            )}
          </section>
        ))}
      </div>
      {presentation === 'floating' ? (
        <div
          className="flex shrink-0 items-center justify-between gap-3 border-t px-4 py-3"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          <div
            className="flex items-center gap-1.5 text-xs"
            style={{ color: 'var(--color-success)' }}
          >
            <TbCheck size={14} />
            <span>自动应用</span>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={handleResetDefaults}
            disabled={!hasChanges}
            className="gap-1.5 text-xs"
          >
            <TbRefresh size={14} />
            恢复默认
          </Button>
        </div>
      ) : null}
    </div>
  );
}
