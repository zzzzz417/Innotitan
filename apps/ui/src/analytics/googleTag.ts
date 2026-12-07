interface EnsureGoogleTagOptions {
  tagId: string;
  analyticsEnabled: boolean;
  isDesktop: boolean;
  doc?: Document;
  win?: Window;
}

export function ensureGoogleTag(options: EnsureGoogleTagOptions): boolean {
  const doc = options.doc ?? document;
  const win = options.win ?? window;

  if (!options.analyticsEnabled || options.isDesktop || !options.tagId.trim()) {
    return false;
  }

  const existing = doc.head.querySelector<HTMLScriptElement>(
    `script[data-google-tag="${options.tagId}"]`
  );
  if (existing) {
    return true;
  }

  const script = doc.createElement('script');
  script.async = true;
  script.src = `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(options.tagId)}`;
  script.dataset.googleTag = options.tagId;
  doc.head.appendChild(script);

  const state = win as Window & {
    dataLayer?: unknown[];
    gtag?: (...args: unknown[]) => void;
  };

  state.dataLayer = state.dataLayer ?? [];
  state.gtag =
    state.gtag ??
    function gtag(...args: unknown[]) {
      state.dataLayer?.push(args);
    };

  state.gtag('js', new Date());
  state.gtag('config', options.tagId);
  return true;
}
