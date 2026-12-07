import { useCallback, useEffect, useState } from 'react';
import { Button, Input, Text, Toggle } from '../ui';
import type { Settings } from '../../stores/settingsStore';
import { updateSetting } from '../../stores/settingsStore';
import { t } from '../../i18n';
import {
  getDesktopMcpStatus,
  syncDesktopMcpConfig,
  type McpServerStatus,
} from '../../services/desktopMcp';
import { notifyError, notifySuccess } from '../../utils/notifications';
import { AgentSetupTabs } from '../mcp/AgentSetupTabs';
import {
  SettingsCard,
  SettingsCardHeader,
  SettingsCardSection,
  SettingsControlRow,
  SettingsSupportBlock,
} from './SettingsPrimitives';

interface ExternalAgentsCardProps {
  settings: Settings;
  isOpen: boolean;
}

function getStatusLabel(status: McpServerStatus['status']): string {
  switch (status) {
    case 'starting':
      return t('settings.mcpStatusStarting');
    case 'running':
      return t('settings.mcpStatusRunning');
    case 'disabled':
      return t('settings.mcpStatusDisabled');
    case 'port_conflict':
      return t('settings.mcpStatusPortConflict');
    case 'error':
      return t('settings.mcpStatusError');
  }
}

function getStatusPillStyle(status: McpServerStatus['status']) {
  switch (status) {
    case 'running':
      return {
        backgroundColor: 'rgba(133, 153, 0, 0.15)',
        color: 'var(--color-success)',
      };
    case 'starting':
      return {
        backgroundColor: 'rgba(181, 137, 0, 0.14)',
        color: 'var(--color-warning)',
      };
    case 'port_conflict':
    case 'error':
      return {
        backgroundColor: 'rgba(220, 50, 47, 0.14)',
        color: 'var(--color-error)',
      };
    default:
      return {
        backgroundColor: 'rgba(128, 128, 128, 0.1)',
        color: 'var(--text-tertiary)',
      };
  }
}

export function ExternalAgentsCard({ settings, isOpen }: ExternalAgentsCardProps) {
  const [status, setStatus] = useState<McpServerStatus>({
    enabled: settings.mcp.enabled,
    port: settings.mcp.port,
    status: settings.mcp.enabled ? 'starting' : 'disabled',
    endpoint: settings.mcp.enabled ? `http://127.0.0.1:${settings.mcp.port}/mcp` : null,
    message: null,
  });
  const [draftPort, setDraftPort] = useState(String(settings.mcp.port));
  const [isSyncing, setIsSyncing] = useState(false);

  useEffect(() => {
    setDraftPort(String(settings.mcp.port));
  }, [settings.mcp.port]);

  const refreshStatus = useCallback(async () => {
    try {
      setStatus(await getDesktopMcpStatus());
    } catch (error) {
      setStatus((prev) => ({
        ...prev,
        enabled: settings.mcp.enabled,
        port: settings.mcp.port,
        endpoint: settings.mcp.enabled ? `http://127.0.0.1:${settings.mcp.port}/mcp` : null,
        status: 'error',
        message: error instanceof Error ? error.message : String(error),
      }));
    }
  }, [settings.mcp.enabled, settings.mcp.port]);

  useEffect(() => {
    if (!isOpen) return;
    void refreshStatus();
  }, [isOpen, refreshStatus]);

  const endpoint = status.endpoint ?? `http://127.0.0.1:${status.port}/mcp`;

  const copyText = useCallback(async (label: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      notifySuccess(t('settings.copySuccess', { label }), {
        toastId: `copy-${label.toLowerCase().replace(/\s+/g, '-')}`,
      });
    } catch (error) {
      notifyError({
        operation: 'copy-external-agent-command',
        error,
        fallbackMessage: t('settings.copyFailed', { label }),
      });
    }
  }, []);

  const handleEnabledChange = useCallback(
    async (enabled: boolean) => {
      updateSetting('mcp', { enabled });
      setIsSyncing(true);
      setStatus((prev) => ({
        ...prev,
        enabled,
        status: enabled ? 'starting' : 'disabled',
        endpoint: enabled ? `http://127.0.0.1:${prev.port}/mcp` : null,
        message: null,
      }));

      try {
        setStatus(await syncDesktopMcpConfig({ enabled, port: settings.mcp.port }));
      } catch (error) {
        setStatus((prev) => ({
          ...prev,
          enabled,
          status: 'error',
          message: error instanceof Error ? error.message : String(error),
        }));
      } finally {
        setIsSyncing(false);
      }
    },
    [settings.mcp.port]
  );

  const handleApplyPort = useCallback(async () => {
    const parsed = Number.parseInt(draftPort, 10);
    if (!Number.isFinite(parsed) || parsed < 1 || parsed > 65535) {
      notifyError({
        operation: 'update-mcp-port',
        error: new Error(`Invalid MCP port: ${draftPort}`),
        fallbackMessage: t('settings.invalidPort'),
      });
      return;
    }

    updateSetting('mcp', { port: parsed });
    setIsSyncing(true);
    setStatus((prev) => ({
      ...prev,
      port: parsed,
      endpoint: prev.enabled ? `http://127.0.0.1:${parsed}/mcp` : null,
      status: prev.enabled ? 'starting' : 'disabled',
      message: null,
    }));

    try {
      setStatus(await syncDesktopMcpConfig({ enabled: settings.mcp.enabled, port: parsed }));
    } catch (error) {
      setStatus((prev) => ({
        ...prev,
        port: parsed,
        status: 'error',
        message: error instanceof Error ? error.message : String(error),
      }));
    } finally {
      setIsSyncing(false);
    }
  }, [draftPort, settings.mcp.enabled]);

  return (
    <SettingsCard className="ph-no-capture">
      <SettingsCardHeader
        title={t('settings.externalAgents')}
        description={t('settings.externalAgentsDescription')}
        action={
          <span
            className="text-xs px-2 py-0.5 rounded-full font-medium"
            style={getStatusPillStyle(status.status)}
          >
            {getStatusLabel(status.status)}
          </span>
        }
      />

      <SettingsControlRow
        label={t('settings.localMcpService')}
        description={t('settings.localMcpServiceDescription')}
        control={
          <Toggle
            checked={settings.mcp.enabled}
            onChange={handleEnabledChange}
            disabled={isSyncing}
          />
        }
      />

      <SettingsControlRow
        divided
        align="start"
        label={t('settings.mcpPort')}
        description={t('settings.mcpPortDescription')}
        control={
          <div className="flex items-center" style={{ gap: 'var(--space-control-gap)' }}>
            <Input
              type="number"
              value={draftPort}
              onChange={(event) => setDraftPort(event.target.value)}
              className="w-28 font-mono"
              min={1}
              max={65535}
            />
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={handleApplyPort}
              disabled={isSyncing}
            >
              {t('common.apply')}
            </Button>
          </div>
        }
      />

      <SettingsCardSection
        divided
        className="flex flex-col"
        style={{ gap: 'var(--space-field-gap)' }}
      >
        <Text variant="caption" color="tertiary">
          {t('settings.mcpUsageNote', { tool: 'get_or_create_workspace' })}
        </Text>

        <SettingsSupportBlock className="flex flex-col" style={{ gap: 'var(--space-helper-gap)' }}>
          <Text variant="caption" weight="semibold">
            {t('common.endpoint')}
          </Text>
          <div
            className="flex items-center justify-between"
            style={{ gap: 'var(--space-control-gap)' }}
          >
            <Text as="code" variant="caption" className="font-mono break-all">
              {endpoint}
            </Text>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => void copyText(t('common.endpoint'), endpoint)}
            >
              {t('common.copy')}
            </Button>
          </div>
        </SettingsSupportBlock>

        <AgentSetupTabs port={status.port} surface="settings" />

        {status.message ? (
          <SettingsSupportBlock
            className="text-sm"
            style={{
              backgroundColor: 'rgba(220, 50, 47, 0.1)',
              border: '1px solid rgba(220, 50, 47, 0.3)',
              color: 'var(--color-error)',
            }}
          >
            {status.message}
          </SettingsSupportBlock>
        ) : null}
      </SettingsCardSection>
    </SettingsCard>
  );
}
