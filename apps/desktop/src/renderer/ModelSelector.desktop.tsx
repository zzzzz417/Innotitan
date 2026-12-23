// 选模型：Web 端是按强弱排的几个档位（滑块），桌面端是模型服务给的一串模型，直接列出来。
// 选过的记下来，新对话接着用（desktop/modelPreference）。

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@ui/components/ui';
import { useModels } from '@ui/hooks/useModels';
import { t } from '@ui/i18n';
import { setPreferredModel } from './desktop/modelPreference';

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
  const { models, isLoading } = useModels(availableProviders);
  if (models.length === 0) {
    return (
      <span className="text-xs" style={{ color: 'var(--text-tertiary)' }}>
        {isLoading ? t('aiAccess.loadingModels') : '没有可用的模型'}
      </span>
    );
  }
  const current = models.find((model) => model.model === currentModel);
  return (
    <Select
      value={current?.model ?? ''}
      onValueChange={(model) => {
        // 列表刷新时 Radix 可能报空值，不算用户选的。
        if (!model) return;
        setPreferredModel(model);
        onChange(model);
      }}
      disabled={disabled}
    >
      <SelectTrigger
        size="sm"
        aria-label="选择模型"
        title={current?.display_name}
        style={{ width: compact ? '164px' : undefined, minWidth: '120px', backgroundColor: 'transparent' }}
      >
        <SelectValue placeholder="选择模型">
          <span className="block truncate text-xs">{current?.display_name}</span>
        </SelectValue>
      </SelectTrigger>
      <SelectContent side="top" align="end" sideOffset={8}>
        {models.map((model) => {
          const blind = requiresVision && model.visionSupport === 'no';
          return (
            <SelectItem key={model.configId} value={model.model} disabled={blind}>
              <span className="flex flex-col">
                <span>{model.display_name}</span>
                {blind || model.description !== model.display_name ? (
                  <span className="text-xs" style={{ color: 'var(--text-tertiary)' }}>
                    {blind ? t('ai.modelRequiresVision') : model.description}
                  </span>
                ) : null}
              </span>
            </SelectItem>
          );
        })}
      </SelectContent>
    </Select>
  );
}
