import { useEffect, useState } from 'react';
import { useModels } from '../hooks/useModels';
import { selectAiProviderConfig, useAiProviderConfigs } from '../stores/aiProviderConfigStore';
import {
  IconButton,
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
  SelectGroup,
  SelectLabel,
} from './ui';
import { notifyError } from '../utils/notifications';
import { t } from '../i18n';
import './ModelSelector.css';

interface ModelSelectorProps {
  currentModel: string;
  availableProviders: string[];
  onChange: (model: string) => void;
  disabled?: boolean;
  compact?: boolean;
  requiresVision?: boolean;
}

export function ModelSelector({
  currentModel,
  availableProviders,
  onChange,
  disabled,
  compact = false,
  requiresVision = false,
}: ModelSelectorProps) {
  const [detailsExpanded, setDetailsExpanded] = useState(false);
  const { models, groupedByProvider, isLoading, error, fromCache, refreshModels } =
    useModels(availableProviders);
  const { selectedConfigId } = useAiProviderConfigs();

  const { anthropic, openai, gemini } = groupedByProvider;
  const tierModels = models.filter((model) => model.configId.startsWith('preset-tier-'));
  const anthropicModels = anthropic.filter((model) => !model.configId.startsWith('preset-tier-'));
  const openaiModels = openai.filter((model) => !model.configId.startsWith('preset-tier-'));
  const geminiModels = gemini.filter((model) => !model.configId.startsWith('preset-tier-'));
  const hasModels =
    tierModels.length > 0 ||
    anthropicModels.length > 0 ||
    openaiModels.length > 0 ||
    geminiModels.length > 0;

  const currentModelMatches = models.filter((model) => model.id === currentModel);
  const selectedValue =
    currentModelMatches.find((model) => model.configId === selectedConfigId)?.configId ??
    currentModelMatches[0]?.configId ??
    models.find((model) => model.configId === selectedConfigId)?.configId ??
    '';
  const selectedModel = models.find((model) => model.configId === selectedValue);
  const selectedTier = tierModels.find((model) => model.configId === selectedValue);
  const selectedTierIndex = Math.max(
    0,
    tierModels.findIndex((model) => model.configId === selectedValue)
  );
  const [sliderTierIndex, setSliderTierIndex] = useState(selectedTierIndex);
  const isModelDisabled = (model: (typeof models)[number]) =>
    requiresVision && model.visionSupport === 'no';
  const isSelectedModelIncompatible = selectedModel ? isModelDisabled(selectedModel) : false;
  const strengthProgress =
    tierModels.length > 1 ? (sliderTierIndex / (tierModels.length - 1)) * 100 : 0;
  const strengthRatio = strengthProgress / 100;
  const strengthFillOffset = 16 * (1 - 2 * strengthRatio);
  const strengthFillOffsetExpression =
    strengthFillOffset >= 0 ? `+ ${strengthFillOffset}px` : `- ${Math.abs(strengthFillOffset)}px`;
  const strengthFillWidth =
    sliderTierIndex === 0 ? '0%' : `calc(${strengthProgress}% ${strengthFillOffsetExpression})`;
  const highestTier = tierModels[tierModels.length - 1];
  const isHighestTier = Boolean(selectedTier) && selectedTier?.configId === highestTier?.configId;

  useEffect(() => {
    setSliderTierIndex(selectedTierIndex);
  }, [selectedTierIndex]);

  const handleValueChange = (value: string) => {
    const selectedModel = models.find((model) => model.configId === value);
    if (selectedModel && !isModelDisabled(selectedModel)) {
      if (!selectedModel.configId.startsWith('preset-tier-')) {
        selectAiProviderConfig(selectedModel.configId);
      }
      onChange(selectedModel.model);
    }
  };

  useEffect(() => {
    if (!error) return;

    notifyError({
      operation: 'refresh-models',
      error,
      fallbackMessage: 'Failed to refresh models',
      toastId: 'refresh-models-error',
    });
  }, [error]);

  if (!hasModels && isLoading) {
    return (
      <span className="text-xs" style={{ color: 'var(--text-tertiary)', opacity: 0.7 }}>
        {t('aiAccess.loadingModels')}
      </span>
    );
  }

  if (!hasModels && !isLoading) {
    return (
      <span className="text-xs" style={{ color: 'var(--text-tertiary)', opacity: 0.5 }}>
        No AI providers
      </span>
    );
  }

  return (
    <div
      data-testid="ai-model-strength-selector"
      className="model-strength-control"
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: compact ? '6px' : '4px',
        minHeight: compact ? '32px' : undefined,
      }}
    >
      <Select
        value={selectedValue}
        onValueChange={handleValueChange}
        onOpenChange={(open) => {
          if (!open) setDetailsExpanded(false);
        }}
        disabled={disabled || isLoading}
      >
        <SelectTrigger
          size="sm"
          aria-label="选择模型档位"
          className={[
            'model-strength-trigger',
            compact ? 'model-strength-trigger--compact' : '',
            selectedTier ? 'model-strength-trigger--tier' : '',
            isHighestTier ? 'model-strength-trigger--highest' : '',
            isSelectedModelIncompatible ? 'model-strength-trigger--incompatible' : '',
          ]
            .filter(Boolean)
            .join(' ')}
          style={{
            width: compact ? '118px' : undefined,
            minWidth: compact ? '108px' : '120px',
            backgroundColor: 'transparent',
          }}
        >
          <SelectValue>
            <span className="model-strength-value">
              <span className="model-strength-value__name">
                {selectedModel?.display_name || '选择模型'}
              </span>
              {selectedTier && <span className="model-strength-value__kind">档位</span>}
              {isHighestTier && (
                <svg
                  className="model-strength-value__bolt"
                  width="13"
                  height="13"
                  viewBox="0 0 16 16"
                  fill="none"
                  aria-hidden="true"
                >
                  <path
                    d="M9.2 1.5 3.7 8.4h3.8l-.7 6.1 5.5-7H8.5l.7-6Z"
                    pathLength="1"
                    stroke="currentColor"
                    strokeWidth="1.35"
                    strokeLinejoin="round"
                  />
                </svg>
              )}
            </span>
          </SelectValue>
        </SelectTrigger>
        <SelectContent
          className="model-strength-menu"
          side="top"
          align="end"
          sideOffset={8}
          style={{
            backgroundColor: 'color-mix(in srgb, var(--bg-elevated) 78%, var(--bg-primary))',
            borderColor: 'color-mix(in srgb, var(--border-secondary) 72%, var(--bg-primary))',
          }}
        >
          {tierModels.length > 0 && (
            <>
              <div className="model-strength-summary">
                {/* eslint-disable-next-line no-restricted-syntax -- this compact in-menu disclosure needs custom Select event handling and exact slider styling */}
                <button
                  type="button"
                  className="model-strength-summary__toggle"
                  data-incompatible={isSelectedModelIncompatible || undefined}
                  aria-expanded={detailsExpanded}
                  onPointerDown={(event) => event.stopPropagation()}
                  onClick={(event) => {
                    event.stopPropagation();
                    setDetailsExpanded((expanded) => !expanded);
                  }}
                >
                  <span>{selectedTier?.display_name ?? '选择档位'}</span>
                  {isHighestTier && (
                    <svg
                      className="model-strength-summary__bolt"
                      width="15"
                      height="15"
                      viewBox="0 0 16 16"
                      fill="none"
                      aria-hidden="true"
                    >
                      <path
                        d="M9.2 1.5 3.7 8.4h3.8l-.7 6.1 5.5-7H8.5l.7-6Z"
                        pathLength="1"
                        stroke="currentColor"
                        strokeWidth="1.35"
                        strokeLinejoin="round"
                      />
                    </svg>
                  )}
                  <svg
                    className="model-strength-summary__chevron"
                    data-expanded={detailsExpanded || undefined}
                    width="13"
                    height="13"
                    viewBox="0 0 16 16"
                    fill="none"
                    aria-hidden="true"
                  >
                    <path
                      d="m6 4 4 4-4 4"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                </button>
              </div>
              {tierModels.length > 1 && (
                <div
                  className={[
                    'model-strength-slider',
                    isHighestTier ? 'model-strength-slider--highest' : '',
                    isSelectedModelIncompatible ? 'model-strength-slider--incompatible' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  onClick={(event) => event.stopPropagation()}
                  onPointerDown={(event) => event.stopPropagation()}
                >
                  <div className="model-strength-slider__rail" aria-hidden="true">
                    <span
                      className="model-strength-slider__fill"
                      style={{ width: strengthFillWidth }}
                    />
                    <span className="model-strength-slider__dots">
                      {tierModels.map((model, index) => (
                        <span
                          key={model.configId}
                          className={[
                            'model-strength-slider__dot',
                            index <= sliderTierIndex ? 'model-strength-slider__dot--active' : '',
                          ]
                            .filter(Boolean)
                            .join(' ')}
                        />
                      ))}
                    </span>
                    {isHighestTier && (
                      <span className="model-strength-slider__sparks">
                        {Array.from({ length: 10 }, (_, index) => (
                          <span key={index} />
                        ))}
                      </span>
                    )}
                  </div>
                  <input
                    className={[
                      'model-strength-slider__input',
                      isHighestTier ? 'model-strength-slider__input--highest' : '',
                    ]
                      .filter(Boolean)
                      .join(' ')}
                    type="range"
                    min={0}
                    max={tierModels.length - 1}
                    step={1}
                    value={sliderTierIndex}
                    aria-label="拖动选择模型档位"
                    aria-valuetext={tierModels[sliderTierIndex]?.display_name}
                    onInput={(event) => {
                      const nextIndex = Number(event.currentTarget.value);
                      setSliderTierIndex(nextIndex);
                      const nextTier = tierModels[nextIndex];
                      if (nextTier) onChange(nextTier.model);
                    }}
                    onKeyDown={(event) => event.stopPropagation()}
                  />
                </div>
              )}
            </>
          )}
          <div
            className="model-strength-details"
            data-expanded={detailsExpanded || undefined}
            aria-hidden={!detailsExpanded}
          >
            <div className="model-strength-details__inner">
              {tierModels.length > 0 && (
                <SelectGroup>
                  <SelectLabel className="model-strength-menu__label">选择档位</SelectLabel>
                  {tierModels.map((model, index) => (
                    <SelectItem
                      key={model.configId}
                      value={model.configId}
                      disabled={isModelDisabled(model)}
                      className={[
                        'model-strength-option',
                        index === tierModels.length - 1 ? 'model-strength-option--highest' : '',
                      ]
                        .filter(Boolean)
                        .join(' ')}
                    >
                      <span className="model-strength-option__copy">
                        <span className="model-strength-option__title-row">
                          <span className="model-strength-option__title">{model.display_name}</span>
                          {index === tierModels.length - 1 && (
                            <svg
                              className="model-strength-option__bolt"
                              width="13"
                              height="13"
                              viewBox="0 0 16 16"
                              fill="none"
                              aria-hidden="true"
                            >
                              <path
                                d="M9.2 1.5 3.7 8.4h3.8l-.7 6.1 5.5-7H8.5l.7-6Z"
                                stroke="currentColor"
                                strokeWidth="1.35"
                                strokeLinejoin="round"
                              />
                            </svg>
                          )}
                        </span>
                        <span className="model-strength-option__description">
                          {isModelDisabled(model)
                            ? t('ai.modelRequiresVision')
                            : model.description || '由服务端配置的模型能力档位'}
                        </span>
                      </span>
                    </SelectItem>
                  ))}
                </SelectGroup>
              )}
              {tierModels.length > 0 &&
                (anthropicModels.length > 0 ||
                  openaiModels.length > 0 ||
                  geminiModels.length > 0) && (
                  <div
                    className="my-1 mx-2 h-px"
                    style={{ backgroundColor: 'var(--border-primary)' }}
                  />
                )}
              {anthropicModels.length > 0 && (
                <SelectGroup>
                  <SelectLabel>Anthropic</SelectLabel>
                  {anthropicModels.map((model) => (
                    <SelectItem
                      key={model.configId}
                      value={model.configId}
                      disabled={isModelDisabled(model)}
                    >
                      {model.display_name}
                      {isModelDisabled(model) ? ` · ${t('ai.modelRequiresVision')}` : ''}
                    </SelectItem>
                  ))}
                </SelectGroup>
              )}
              {anthropicModels.length > 0 && openaiModels.length > 0 && (
                <div
                  className="my-1 mx-2 h-px"
                  style={{ backgroundColor: 'var(--border-primary)' }}
                />
              )}
              {openaiModels.length > 0 && (
                <SelectGroup>
                  <SelectLabel>OpenAI</SelectLabel>
                  {openaiModels.map((model) => (
                    <SelectItem
                      key={model.configId}
                      value={model.configId}
                      disabled={isModelDisabled(model)}
                    >
                      {model.display_name}
                      {isModelDisabled(model) ? ` · ${t('ai.modelRequiresVision')}` : ''}
                    </SelectItem>
                  ))}
                </SelectGroup>
              )}
              {(anthropicModels.length > 0 || openaiModels.length > 0) &&
                geminiModels.length > 0 && (
                  <div
                    className="my-1 mx-2 h-px"
                    style={{ backgroundColor: 'var(--border-primary)' }}
                  />
                )}
              {geminiModels.length > 0 && (
                <SelectGroup>
                  <SelectLabel>Gemini</SelectLabel>
                  {geminiModels.map((model) => (
                    <SelectItem
                      key={model.configId}
                      value={model.configId}
                      disabled={isModelDisabled(model)}
                    >
                      {model.display_name}
                      {isModelDisabled(model) ? ` · ${t('ai.modelRequiresVision')}` : ''}
                    </SelectItem>
                  ))}
                </SelectGroup>
              )}
            </div>
          </div>
        </SelectContent>
      </Select>

      {!compact && (
        <IconButton
          size="sm"
          onClick={() => refreshModels()}
          disabled={isLoading}
          title={fromCache ? 'Refresh models (currently cached)' : 'Refresh models'}
          style={{ opacity: isLoading ? 0.5 : 0.7, cursor: isLoading ? 'wait' : 'pointer' }}
        >
          <svg
            width="12"
            height="12"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            style={{
              animation: isLoading ? 'spin 1s linear infinite' : 'none',
            }}
          >
            <path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
            <path d="M3 3v5h5" />
            <path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16" />
            <path d="M16 21h5v-5" />
          </svg>
        </IconButton>
      )}
      <style>{`
        @keyframes spin {
          from { transform: rotate(0deg); }
          to { transform: rotate(360deg); }
        }
      `}</style>
    </div>
  );
}
