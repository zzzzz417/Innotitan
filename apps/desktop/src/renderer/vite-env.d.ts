/// <reference types="vite/client" />

import type { ShareContext } from '@ui/types/share';

interface ImportMetaEnv {
  readonly VITE_PUBLIC_POSTHOG_KEY?: string;
  readonly VITE_PUBLIC_POSTHOG_HOST?: string;
  readonly VITE_SENTRY_DSN?: string;
  readonly VITE_SENTRY_ENVIRONMENT?: string;
  readonly VITE_ENABLE_SHARE?: string;
  readonly VITE_FRONTEND_GIT_SHA?: string;
  readonly VITE_REQUIRE_AUTH?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

declare global {
  interface Window {
    __UNSUPPORTED_BROWSER?: boolean;
    __OPENSCAD_RENDERING_UNAVAILABLE?: boolean;
    __SHARE_CONTEXT?: ShareContext;
    __SHARE_ENABLED?: boolean;
  }
}

export {};
