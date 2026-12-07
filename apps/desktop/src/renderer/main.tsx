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
import { initializePlatform } from '@ui/platform';
import { loadSettings } from '@ui/stores/settingsStore';
import { initializeSsoSession, redirectUnauthenticatedWebUserToLogin } from '@ui/auth/ssoSession';
import { isLoggedIn } from '@ui/stores/authStore';
import { isSsoLoginRedirectInProgress, redirectToSsoLogin } from '@ui/auth/redirectToLogin';
import { WebAuthSessionBoundary } from '@ui/auth/WebAuthSessionBoundary';
import { WebUserProfileSync } from '@ui/auth/WebUserProfileSync';
import { MobileWebBackNavigationBoundary } from '@ui/auth/MobileWebBackNavigationBoundary';
import { isFrontendAuthRequired, isPublicCommunityPathname } from '@ui/auth/frontendAuthPolicy';
import { toast } from 'sonner';
import { applyDocumentLanguage } from '@ui/i18n/documentLanguage';
import { getStoredLocale, useI18n } from '@ui/i18n';
import { applyStoredTheme } from './bootstrapTheme';
import { initializePwaChromeSync } from './pwaChrome.web';
import { WebDialogHost } from './dialogService.web';
import '@ui/index.css';
import './web.css';
import { getDesktopAuthBridge } from '@ui/platform/desktopAuth';
import { installKernelState } from './desktop/kernel';
import { loadConversationRecords } from './aiConversationService.desktop';
import { installDiskWatcher, loadWorkspaceSnapshot, startWorkspaceSync } from './desktop/workspace';
import { installRenderHost } from './desktop/renderHost';

document.documentElement.dataset.platform = 'web';
document.documentElement.dataset.runtime = getDesktopAuthBridge() ? 'electron' : 'web';
initializePwaChromeSync();
applyDocumentLanguage(getStoredLocale());
configureLocalMonaco();

function DocumentLanguageSync() {
  const { locale } = useI18n();

  useEffect(() => {
    applyDocumentLanguage(locale);
  }, [locale]);

  useEffect(() => {
    void getDesktopAuthBridge()?.ready();
  }, []);

  return null;
}

const initialShareContext = parseShareContext(window.location.pathname, window.location.search);
if (initialShareContext) {
  window.__SHARE_CONTEXT = initialShareContext;
}

applyStoredTheme();

window.__SHARE_ENABLED = resolveShareFeatureEnabled(import.meta.env.VITE_ENABLE_SHARE);

// Prevent accidental tab close when there are unsaved changes.
// We import the store module at the top level (it's a singleton) and read
// state in the beforeunload handler. Registered here rather than in a React
// effect to guarantee it's never missed due to platform bridge timing.
import { getProjectState } from '@ui/stores/projectStore';

window.addEventListener('beforeunload', (e) => {
  try {
    if (isSsoLoginRedirectInProgress()) return;
    const files = getProjectState().files;
    const anyDirty = Object.values(files).some((f) => f.content !== f.savedContent);
    if (anyDirty) {
      e.preventDefault();
      e.returnValue = '';
    }
  } catch {
    // Store not initialized yet — nothing to protect
  }
});

function renderBootMessage(
  title: string,
  detail?: string,
  options: { showLoginButton?: boolean } = {}
): void {
  const root = document.getElementById('root');
  if (!root) return;
  root.innerHTML = `
    <div style="min-height:100vh;display:flex;align-items:center;justify-content:center;background:var(--bg-primary,#0d1117);color:var(--text-primary,#e6edf3);font-family:system-ui,sans-serif;padding:24px;text-align:center;">
      <div style="max-width:28rem;">
        <div style="font-size:1.05rem;font-weight:600;margin-bottom:8px;">${title}</div>
        ${detail ? `<div style="font-size:0.875rem;opacity:0.75;margin-bottom:16px;white-space:pre-wrap;">${detail}</div>` : ''}
        ${
          options.showLoginButton
            ? `<button id="innocad-retry-login" type="button" style="padding:8px 14px;border-radius:8px;border:1px solid var(--accent-primary,#268bd2);background:var(--accent-primary,#268bd2);color:var(--text-inverse,#fff);cursor:pointer;font:inherit;">
          前往登录
        </button>`
            : ''
        }
      </div>
    </div>
  `;
  document.getElementById('innocad-retry-login')?.addEventListener('click', () => {
    void redirectToSsoLogin();
  });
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

  const root = ReactDOM.createRoot(document.getElementById('root')!);

  const renderApp = () =>
    root.render(
      <PostHogProvider client={posthog}>
        <ThemeProvider>
          <DocumentLanguageSync />
          <AnalyticsRuntimeProvider>
            <WebAuthSessionBoundary>
              <WebUserProfileSync />
              <ErrorBoundary>
                <MobileWebBackNavigationBoundary>
                  <ModelingRecoveryBoundary>
                    <App />
                  </ModelingRecoveryBoundary>
                  <WebDialogHost />
                </MobileWebBackNavigationBoundary>
              </ErrorBoundary>
            </WebAuthSessionBoundary>
          </AnalyticsRuntimeProvider>
        </ThemeProvider>
      </PostHogProvider>
    );

  // Show a lightweight boot screen while SSO init / login redirect runs.
  // Do not mount the full app until a session exists.
  renderBootMessage('正在启动 InnoCAD Studio…', '检查登录状态');

  void (async () => {
    try {
      const ssoResult = await initializeSsoSession();
      if (ssoResult.handled) {
        if (ssoResult.success) {
          toast.success('登录成功');
        } else if (ssoResult.error) {
          toast.error(`登录失败：${ssoResult.error}`);
        }
      }

      const publicCommunityRoute = isPublicCommunityPathname(window.location.pathname);
      if (isFrontendAuthRequired() && !publicCommunityRoute && !isLoggedIn()) {
        renderBootMessage('需要登录', '正在跳转到登录页面…');
        const redirected = await redirectUnauthenticatedWebUserToLogin();
        if (redirected) {
          // Full-page navigation in progress; keep the boot screen.
          return;
        }
        renderBootMessage(
          '无法自动跳转登录',
          '请点击下方按钮前往登录。登录后即可使用服务端托管模型和 AI 对话。',
          { showLoginButton: true }
        );
        return;
      }

      // Local project recovery snapshots must be readable before the workspace restores them.
      await hydrateRecoveryStorageWithin(RECOVERY_STORAGE_HYDRATE_TIMEOUT_MS);
      // 桌面端：项目文件在工作区目录里，界面恢复前读进来；内核改的文件读回来；内核的渲染请求在这里做。
      installKernelState();
      await Promise.all([loadWorkspaceSnapshot(), loadConversationRecords()]);
      installDiskWatcher();
      installRenderHost();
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
      console.error('[main] Bootstrap auth gate failed:', error);
      captureSentryException(error, { tags: { phase: 'auth-gate' } });
      renderBootMessage('启动失败', error instanceof Error ? error.message : String(error), {
        showLoginButton: true,
      });
    }
  })();
}
