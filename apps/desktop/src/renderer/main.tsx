import '@ui/sentry';
import { useEffect } from 'react';
import ReactDOM from 'react-dom/client';
import posthog from 'posthog-js';
import { PostHogProvider } from '@posthog/react';
import App from '@ui/App';
import { ModelingRecoveryBoundary } from '@ui/components/ModelingRecoveryBoundary';
import {
  captureAppOpened,
  captureBootstrapError,
  initializePostHog,
} from '@ui/analytics/bootstrap';
import { shouldCaptureBootstrapAnalytics } from '@ui/analytics/bootstrapPolicy';
import { AnalyticsRuntimeProvider } from '@ui/analytics/runtime';
import { ErrorBoundary } from '@ui/components/ErrorBoundary';
import { ThemeProvider } from '@ui/contexts/ThemeContext';
import { captureSentryException } from '@ui/sentry';
import { parseShareContext } from '@ui/services/shareRouting';
import { resolveShareFeatureEnabled } from '@ui/services/shareFeaturePolicy';
import { configureLocalMonaco } from '@ui/services/localMonaco';
import {
  hydrateRecoveryStorageWithin,
  RECOVERY_STORAGE_HYDRATE_TIMEOUT_MS,
} from '@ui/services/recoveryStorage';
import { initFormatter } from '@ui/utils/formatter';
import { installAutoHideScrollbars } from '@ui/utils/autoHideScrollbars';
import { initializePlatform } from '@ui/platform';
import { loadSettings } from '@ui/stores/settingsStore';
import { MobileWebBackNavigationBoundary } from '@ui/auth/MobileWebBackNavigationBoundary';
import { applyDocumentLanguage } from '@ui/i18n/documentLanguage';
import { getStoredLocale, useI18n } from '@ui/i18n';
import { applyStoredTheme } from './bootstrapTheme';
import { initializePwaChromeSync } from './pwaChrome.web';
import { WebDialogHost } from './dialogService.web';
import '@ui/index.css';
import './web.css';
import './desktop.css';
import { desktopBridge, installKernelState, waitForKernel } from './desktop/kernel';
import { loadConversationRecords } from './aiConversationService.desktop';
import { flushBeforeClose, installDiskWatcher, loadWorkspaceSnapshot, startWorkspaceSync } from './desktop/workspace';
import { ProjectSync } from './desktop/ProjectSync';
import { UpdateNotice } from './desktop/UpdateNotice';
import { TemplateDialog } from './desktop/TemplateDialog';
import { DesktopWindowTitle } from './desktop/DesktopWindowTitle';
import { installCommands } from './desktop/commands';
import { installWindowChrome } from './desktop/windowChrome';
import { installRenderHost } from './desktop/renderHost';

document.documentElement.dataset.platform = 'web';
document.documentElement.dataset.runtime = 'electron';
installWindowChrome();
installAutoHideScrollbars();
initializePwaChromeSync();
applyDocumentLanguage(getStoredLocale());
configureLocalMonaco();

function DocumentLanguageSync() {
  const { locale } = useI18n();

  useEffect(() => {
    applyDocumentLanguage(locale);
    desktopBridge().window.setLocale(locale);
  }, [locale]);

  return null;
}

const initialShareContext = parseShareContext(window.location.pathname, window.location.search);
if (initialShareContext) {
  window.__SHARE_CONTEXT = initialShareContext;
}

applyStoredTheme();

window.__SHARE_ENABLED = resolveShareFeatureEnabled(import.meta.env.VITE_ENABLE_SHARE);

/** 界面还没挂载时的提示；`onRetry` 有值时带一个重试按钮。 */
function renderBootMessage(title: string, detail?: string, onRetry?: () => void): void {
  const root = document.getElementById('root');
  if (!root) return;
  root.innerHTML = `
    <div style="min-height:100vh;display:flex;align-items:center;justify-content:center;background:var(--bg-primary,#0d1117);color:var(--text-primary,#e6edf3);font-family:system-ui,sans-serif;padding:24px;text-align:center;-webkit-app-region:drag;">
      <div style="max-width:36rem;-webkit-app-region:no-drag;">
        <div data-boot="title" style="font-size:1.05rem;font-weight:600;margin-bottom:8px;"></div>
        <div data-boot="detail" style="font-size:0.875rem;opacity:0.75;margin-bottom:16px;white-space:pre-wrap;overflow-wrap:anywhere;user-select:text;"></div>
        <button data-boot="retry" type="button" style="padding:8px 14px;border-radius:8px;border:1px solid var(--accent-primary,#268bd2);background:var(--accent-primary,#268bd2);color:var(--text-inverse,#fff);cursor:pointer;font:inherit;">重试</button>
      </div>
    </div>
  `;
  root.querySelector('[data-boot="title"]')!.textContent = title;
  root.querySelector('[data-boot="detail"]')!.textContent = detail ?? '';
  const retry = root.querySelector<HTMLButtonElement>('[data-boot="retry"]')!;
  if (onRetry) retry.addEventListener('click', onRetry);
  else retry.remove();
}

if (window.__UNSUPPORTED_BROWSER) {
  // eslint-disable-next-line no-console
  console.warn('[main] Browser unsupported — skipping app render');
} else {
  const analyticsEnabled = loadSettings().privacy.analyticsEnabled;
  const posthogReady = initializePostHog(posthog, { analyticsEnabled });
  const shouldCaptureBootstrapEvents = shouldCaptureBootstrapAnalytics(
    posthogReady,
    analyticsEnabled
  );

  initFormatter().catch((error) => {
    console.error('[main] Failed to initialize formatter:', error);
  });

  const renderApp = () => {
    const container = document.getElementById('root')!;
    container.replaceChildren();
    ReactDOM.createRoot(container).render(
      <PostHogProvider client={posthog}>
        <ThemeProvider>
          <DocumentLanguageSync />
          <DesktopWindowTitle />
          <ProjectSync />
          <UpdateNotice />
          <TemplateDialog />
          <AnalyticsRuntimeProvider>
            <ErrorBoundary>
              <MobileWebBackNavigationBoundary>
                <ModelingRecoveryBoundary>
                  <App />
                </ModelingRecoveryBoundary>
                <WebDialogHost />
              </MobileWebBackNavigationBoundary>
            </ErrorBoundary>
          </AnalyticsRuntimeProvider>
        </ThemeProvider>
      </PostHogProvider>
    );
  };

  renderBootMessage('正在启动 InnoCAD Studio…');

  void (async () => {
    try {
      installKernelState();
      // 内核起不来（最常见的是还没填模型密钥）时把原因显示出来；内核会自己重试，填好后自动进入。
      await waitForKernel((message) => {
        renderBootMessage('还不能开始', message, () => void desktopBridge().retryKernel());
        desktopBridge().updates.pageReady();
      });

      // Local project recovery snapshots must be readable before the workspace restores them.
      await hydrateRecoveryStorageWithin(RECOVERY_STORAGE_HYDRATE_TIMEOUT_MS);
      // 桌面端：项目都在磁盘上，界面恢复前读进来；内核改的文件读回来；内核的渲染请求在这里做。
      await Promise.all([loadWorkspaceSnapshot(), loadConversationRecords()]);
      installDiskWatcher();
      installRenderHost();
      installCommands();
      desktopBridge().window.onBeforeClose(flushBeforeClose);
      renderApp();
      // App 从社区等入口启动、没走工作区恢复时，也要开始写盘。
      setTimeout(startWorkspaceSync, 5000);

      try {
        const platform = await initializePlatform();
        if (shouldCaptureBootstrapEvents) {
          captureAppOpened(posthog, {
            analyticsEnabled,
            capabilities: platform.capabilities,
          });
        }
      } catch (error) {
        captureSentryException(error, { tags: { phase: 'platform-init' } });
        if (shouldCaptureBootstrapEvents) {
          captureBootstrapError(posthog, error, {
            analyticsEnabled,
            operation: 'platform-init',
          });
        }
        console.error('[main] Failed to initialize platform:', error);
      }
    } catch (error) {
      console.error('[main] 启动失败：', error);
      captureSentryException(error, { tags: { phase: 'bootstrap' } });
      renderBootMessage('启动失败', error instanceof Error ? error.message : String(error), () =>
        window.location.reload()
      );
    }
  })();
}
