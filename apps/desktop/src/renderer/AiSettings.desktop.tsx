// 设置里的“AI”：新对话用哪个模型，以及模型服务在哪里配。Web 端的这一页讲的是后台配置的档位。

import { forwardRef, useEffect, useImperativeHandle } from 'react';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@ui/components/ui';
import {
  SettingsCard,
  SettingsCardHeader,
  SettingsControlRow,
} from '@ui/components/settings/SettingsPrimitives';
import { getServerManagedDefaultModel } from '@ui/services/aiTierCatalog';
import { useAiProviderConfigs } from '@ui/stores/aiProviderConfigStore';
import { setPreferredModel, usePreferredModel } from './desktop/modelPreference';

export interface AiSettingsHandle {
  save: () => void;
}

interface AiSettingsProps {
  isOpen: boolean;
  onCanSaveChange: (canSave: boolean) => void;
  showProviderSettings?: boolean;
}

const FOLLOW_DEFAULT = 'default';

export const AiSettings = forwardRef<AiSettingsHandle, AiSettingsProps>(({ onCanSaveChange }, ref) => {
  const { configs } = useAiProviderConfigs();
  const preferred = usePreferredModel();
  const fallback = configs.find((config) => config.model === getServerManagedDefaultModel());

  // 选了就生效，没有要保存的。
  useEffect(() => onCanSaveChange(false), [onCanSaveChange]);
  useImperativeHandle(ref, () => ({ save: () => {} }), []);

  return (
    <SettingsCard>
      <SettingsCardHeader
        title="模型"
        description="模型服务的地址和密钥写在配置目录的 auth.json 里（菜单“文件 → 打开配置目录”），改完重启应用生效。"
      />
      <SettingsControlRow
        label="新对话用的模型"
        description="在输入框旁边换模型时，这里会跟着变。"
        control={
          <Select
            value={configs.some((config) => config.model === preferred) ? preferred! : FOLLOW_DEFAULT}
            onValueChange={(value) => {
              if (value) setPreferredModel(value === FOLLOW_DEFAULT ? null : value);
            }}
          >
            <SelectTrigger size="sm" aria-label="新对话用的模型" style={{ minWidth: '200px' }}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={FOLLOW_DEFAULT}>默认{fallback ? `（${fallback.name}）` : ''}</SelectItem>
              {configs.map((config) => (
                <SelectItem key={config.id} value={config.model}>
                  {config.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        }
      />
    </SettingsCard>
  );
});
AiSettings.displayName = 'AiSettings';
