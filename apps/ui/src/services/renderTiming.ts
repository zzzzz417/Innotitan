export interface PreviewRenderTimings {
  /** Time spent by the geometry engine; historical when cacheHit is true. */
  compileMs: number | null;
  /** This request's preparation, queueing and geometry/cache lookup, up to the output. */
  requestMs: number;
  cacheHit: boolean;
  offParseMs: number | null;
  threeBuildMs: number | null;
  /** From request start to the first frame of the complete model, not its coarse proxy. */
  firstFrameMs: number | null;
}

export interface PreviewRenderSession {
  revision: number;
  startedAt: number;
  finishedAt: number | null;
  status: 'rendering' | 'loading' | 'complete' | 'failed' | 'cancelled';
  url: string | null;
  timings: PreviewRenderTimings | null;
}

type TimingStage = 'offParseMs' | 'threeBuildMs' | 'firstFrameMs';
interface TimingEntry {
  targetKey?: string;
  session: PreviewRenderSession;
  snapshot: PreviewRenderTimings;
}

const timingEntries = new Map<string, TimingEntry>();
const targetSessions = new Map<string, PreviewRenderSession>();
const listeners = new Set<() => void>();
const MAX_TIMING_ENTRIES = 24;
const MAX_TARGET_SESSIONS = 64;
let notificationPending = false;
let requestRevision = 0;

/** The same relative path in two projects must not share a live clock. */
export function getPreviewRenderTargetKey(
  path: string | null | undefined,
  state: { projectRoot: string | null; files: Record<string, { id: string }> }
): string {
  const target = path ?? '__workspace_preview__';
  const file = state.files[target];
  return file ? `${state.projectRoot ?? ''}\u0000${file.id}\u0000${target}` : target;
}

function rounded(value: number | undefined): number | null {
  return value === undefined || !Number.isFinite(value) ? null : Math.max(0, Math.round(value));
}

function notifyListeners() {
  // Object construction is measured during React render. Notify after commit.
  if (!notificationPending) {
    notificationPending = true;
    queueMicrotask(() => {
      notificationPending = false;
      for (const listener of listeners) listener();
    });
  }
}

function publishTiming(url: string, entry: TimingEntry) {
  if (typeof window !== 'undefined') {
    const target = window as Window & {
      __INNOCAD_RENDER_TIMINGS__?: Record<string, PreviewRenderTimings>;
    };
    target.__INNOCAD_RENDER_TIMINGS__ ??= {};
    target.__INNOCAD_RENDER_TIMINGS__[url] = entry.snapshot;
  }
  notifyListeners();
}

function evictTiming(url: string) {
  const entry = timingEntries.get(url);
  timingEntries.delete(url);
  if (
    entry?.targetKey &&
    targetSessions.get(entry.targetKey)?.revision === entry.session.revision
  ) {
    targetSessions.delete(entry.targetKey);
  }
  if (typeof window !== 'undefined') {
    const target = window as Window & {
      __INNOCAD_RENDER_TIMINGS__?: Record<string, PreviewRenderTimings>;
    };
    delete target.__INNOCAD_RENDER_TIMINGS__?.[url];
  }
}

function updateSession(entry: TimingEntry, session: PreviewRenderSession) {
  entry.session = session;
  if (entry.targetKey && targetSessions.get(entry.targetKey)?.revision === session.revision) {
    targetSessions.set(entry.targetKey, session);
  }
}

export function getPreviewRenderTiming(url: string): PreviewRenderTimings | null {
  return timingEntries.get(url)?.snapshot ?? null;
}

export function getPreviewRenderSession(
  targetKey?: string,
  url?: string
): PreviewRenderSession | null {
  const session = targetKey ? targetSessions.get(targetKey) : undefined;
  if (session) {
    const terminal = session.finishedAt !== null;
    if (
      (!terminal || !url || session.url === url) &&
      (session.status !== 'complete' || session.url === url)
    )
      return session;
  }
  return (url ? timingEntries.get(url)?.session : undefined) ?? null;
}

/** Changes only for a successful new geometry result, not stage measurements. */
export function getPreviewRenderRequestRevision(url: string): number {
  return timingEntries.get(url)?.session.revision ?? 0;
}

export function subscribePreviewRenderTimings(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function beginPreviewRenderSession(
  targetKey: string,
  startedAt = performance.now(),
  previousUrl: string | null = null
): number {
  const revision = ++requestRevision;
  targetSessions.delete(targetKey);
  if (targetSessions.size >= MAX_TARGET_SESSIONS) {
    const oldest = targetSessions.keys().next().value;
    if (oldest) {
      const oldSession = targetSessions.get(oldest);
      if (
        oldSession?.url &&
        timingEntries.get(oldSession.url)?.session.revision === oldSession.revision
      )
        evictTiming(oldSession.url);
      targetSessions.delete(oldest);
    }
  }
  targetSessions.set(targetKey, {
    revision,
    startedAt,
    finishedAt: null,
    status: 'rendering',
    url: previousUrl,
    timings: null,
  });
  notifyListeners();
  return revision;
}

export function stopPreviewRenderSession(
  targetKey: string,
  revision: number,
  status: 'failed' | 'cancelled'
) {
  const previous = targetSessions.get(targetKey);
  if (!previous || previous.revision !== revision || previous.finishedAt !== null) return;
  const session = { ...previous, status, finishedAt: performance.now() };
  targetSessions.set(targetKey, session);
  const entry = session.url ? timingEntries.get(session.url) : undefined;
  if (entry?.session.revision === revision) entry.session = session;
  notifyListeners();
}

export function stopPreviewRenderTiming(
  url: string,
  status: 'failed' | 'cancelled',
  expectedRevision = getPreviewRenderRequestRevision(url)
) {
  const entry = timingEntries.get(url);
  if (!entry || entry.session.revision !== expectedRevision || entry.session.finishedAt !== null)
    return;
  if (entry.targetKey) stopPreviewRenderSession(entry.targetKey, expectedRevision, status);
  else {
    entry.session = { ...entry.session, status, finishedAt: performance.now() };
    notifyListeners();
  }
}

export function registerPreviewRenderTiming(
  url: string,
  options: {
    startedAt: number;
    compileMs?: number;
    cacheHit?: boolean;
    targetKey?: string;
    requestRevision?: number;
  }
) {
  const pending = options.targetKey ? targetSessions.get(options.targetKey) : undefined;
  if (
    options.requestRevision !== undefined &&
    (!pending || pending.revision !== options.requestRevision || pending.finishedAt !== null)
  )
    return;
  timingEntries.delete(url);
  if (timingEntries.size >= MAX_TIMING_ENTRIES) {
    const oldest = timingEntries.keys().next().value;
    if (oldest) evictTiming(oldest);
  }
  const snapshot: PreviewRenderTimings = {
    compileMs: rounded(options.compileMs),
    requestMs: rounded(performance.now() - options.startedAt) ?? 0,
    cacheHit: options.cacheHit ?? false,
    offParseMs: null,
    threeBuildMs: null,
    firstFrameMs: null,
  };
  const entry: TimingEntry = {
    targetKey: options.targetKey,
    session: {
      revision: pending?.revision ?? ++requestRevision,
      startedAt: options.startedAt,
      finishedAt: null,
      status: 'loading',
      url,
      timings: snapshot,
    },
    snapshot,
  };
  timingEntries.set(url, entry);
  updateSession(entry, entry.session);
  publishTiming(url, entry);
}

export function recordPreviewTiming(
  url: string,
  stage: TimingStage,
  durationMs?: number,
  expectedRevision?: number
) {
  const entry = timingEntries.get(url);
  if (
    !entry ||
    entry.session.finishedAt !== null ||
    (expectedRevision !== undefined && entry.session.revision !== expectedRevision) ||
    (entry.targetKey && targetSessions.get(entry.targetKey)?.revision !== entry.session.revision)
  )
    return;
  const duration = rounded(durationMs ?? performance.now() - entry.session.startedAt);
  entry.snapshot = { ...entry.snapshot, [stage]: duration };
  updateSession(entry, {
    ...entry.session,
    timings: entry.snapshot,
    ...(stage === 'firstFrameMs'
      ? { status: 'complete' as const, finishedAt: entry.session.startedAt + (duration ?? 0) }
      : {}),
  });
  publishTiming(url, entry);
  if (stage === 'firstFrameMs') {
    console.debug('[InnoCAD] preview timings', { url, ...entry.snapshot });
  }
}
