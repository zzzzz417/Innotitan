import type { AutoSaveState } from '../hooks/useAutoSave';
import type { PausedCloudSyncProject } from '../stores/projectCloudSyncEligibilityStore';
import type { CloudSyncProjectFailure } from './projectCloudSync';

/**
 * What the user can do differs by cause, so each failed project gets one kind:
 * - quota: the account's cloud storage is full (41301 / 413).
 * - invalid: the backend rejected the project content (400), e.g. a file over the size limit.
 * - modeling-conflict: the cloud copy holds modeling data this client cannot write.
 * - cloud-missing: the cloud row is gone without a deletion record; uploads are fenced.
 * - retrying: a transient failure the automatic retry is expected to clear.
 * - rejected: any other non-retryable rejection.
 */
export type CloudSyncIssueKind =
  | 'quota'
  | 'invalid'
  | 'modeling-conflict'
  | 'cloud-missing'
  | 'retrying'
  | 'rejected';

export interface CloudSyncProjectIssue {
  /** Stable React key and diagnostics reference. */
  key: string;
  fileId: string | null;
  projectId: number | null;
  projectName: string;
  kind: CloudSyncIssueKind;
  operation: 'upload' | 'pull' | null;
  code: number | null;
  httpStatus: number | null;
  message: string;
  /** Set when the backend named one file over the per-file size limit. */
  oversizedFile?: { path: string; limitBytes: number };
}

export interface CloudSyncRoundIssue {
  message: string;
  retryAt: number | null;
}

export interface CloudSyncIssueSummary {
  /** Projects that need the user, then projects the automatic retry is still working on. */
  projectIssues: CloudSyncProjectIssue[];
  needsActionCount: number;
  retryingCount: number;
  paused: PausedCloudSyncProject[];
  /** A whole-round failure (network, timeout, sign-in) not attributable to one project. */
  round: CloudSyncRoundIssue | null;
  conversation: CloudSyncRoundIssue | null;
  /** Whether the panel has anything to show; it can only be opened when true. */
  hasIssues: boolean;
}

type IssueSource = Pick<
  AutoSaveState,
  'error' | 'retryAt' | 'failedProjects' | 'unavailableProjectDetails' | 'conversationSync'
>;

const MODELING_CONFLICT_CODES = new Set([40910, 40913, 40914]);
const OVERSIZED_FILE_PATTERN = /项目文件\s+(.+?)\s+不能超过\s+(\d+)\s*字节/;

export function classifyCloudSyncFailure(failure: CloudSyncProjectFailure): CloudSyncIssueKind {
  if (failure.code === 41301 || failure.httpStatus === 413) return 'quota';
  if (failure.code !== null && MODELING_CONFLICT_CODES.has(failure.code)) {
    return 'modeling-conflict';
  }
  if (failure.retryable) return 'retrying';
  if (failure.httpStatus === 400 || failure.code === 400) return 'invalid';
  return 'rejected';
}

function oversizedFileOf(message: string): CloudSyncProjectIssue['oversizedFile'] {
  const match = OVERSIZED_FILE_PATTERN.exec(message);
  if (!match) return undefined;
  return { path: match[1], limitBytes: Number(match[2]) };
}

const NEEDS_ACTION_ORDER: Record<CloudSyncIssueKind, number> = {
  'cloud-missing': 0,
  quota: 1,
  invalid: 2,
  'modeling-conflict': 3,
  rejected: 4,
  retrying: 5,
};

export function summarizeCloudSyncIssues(
  state: IssueSource,
  paused: PausedCloudSyncProject[]
): CloudSyncIssueSummary {
  const pausedIds = new Set(paused.map((project) => project.fileId));
  const projectIssues: CloudSyncProjectIssue[] = [];

  for (const project of state.unavailableProjectDetails ?? []) {
    if (pausedIds.has(project.fileId)) continue;
    projectIssues.push({
      key: `missing:${project.fileId}`,
      fileId: project.fileId,
      projectId: null,
      projectName: project.projectName,
      kind: 'cloud-missing',
      operation: null,
      code: null,
      httpStatus: null,
      message: '',
    });
  }
  (state.failedProjects ?? []).forEach((failure, index) => {
    if (failure.fileId && pausedIds.has(failure.fileId)) return;
    const kind = classifyCloudSyncFailure(failure);
    projectIssues.push({
      key: `failed:${failure.fileId ?? `remote-${failure.projectId ?? index}`}:${failure.operation}`,
      fileId: failure.fileId,
      projectId: failure.projectId,
      projectName: failure.projectName,
      kind,
      operation: failure.operation,
      code: failure.code,
      httpStatus: failure.httpStatus,
      message: failure.message,
      ...(kind === 'invalid' && oversizedFileOf(failure.message)
        ? { oversizedFile: oversizedFileOf(failure.message) }
        : {}),
    });
  });
  projectIssues.sort((a, b) => NEEDS_ACTION_ORDER[a.kind] - NEEDS_ACTION_ORDER[b.kind]);

  const retryingCount = projectIssues.filter((issue) => issue.kind === 'retrying').length;
  const needsActionCount = projectIssues.length - retryingCount;
  // Per-project failures (including ones of projects now kept local) already explain the
  // round's message; only a round-level failure (network, timeout, sign-in) stands on its own.
  const explainedByProjects =
    (state.failedProjects?.length ?? 0) > 0 || (state.unavailableProjectDetails?.length ?? 0) > 0;
  const round =
    state.error && !explainedByProjects ? { message: state.error, retryAt: state.retryAt } : null;
  const conversation = state.conversationSync?.error
    ? { message: state.conversationSync.error, retryAt: state.conversationSync.retryAt ?? null }
    : null;

  return {
    projectIssues,
    needsActionCount,
    retryingCount,
    paused,
    round,
    conversation,
    hasIssues: projectIssues.length > 0 || paused.length > 0 || Boolean(round || conversation),
  };
}

function redactPaths(message: string): string {
  return message.replace(
    new RegExp(OVERSIZED_FILE_PATTERN.source, 'g'),
    (_match, _path: string, limit: string) => `项目文件 <file> 不能超过 ${limit} 字节`
  );
}

/**
 * Text a user can paste into a support request: codes, backend messages with file paths
 * redacted, and short identifiers. No project names, source, file contents or full identities.
 */
export function buildCloudSyncDiagnostics(
  summary: CloudSyncIssueSummary,
  now: Date = new Date()
): string {
  const shortId = (id: string | null) => (id ? id.slice(0, 8) : null);
  return JSON.stringify(
    {
      generatedAt: now.toISOString(),
      userAgent: typeof navigator === 'undefined' ? null : navigator.userAgent,
      projects: summary.projectIssues.map((issue) => ({
        kind: issue.kind,
        operation: issue.operation,
        code: issue.code,
        httpStatus: issue.httpStatus,
        message: issue.message ? redactPaths(issue.message) : null,
        projectId: issue.projectId,
        fileId: shortId(issue.fileId),
      })),
      pausedProjects: summary.paused.map((project) => shortId(project.fileId)),
      round: summary.round,
      conversation: summary.conversation,
    },
    null,
    2
  );
}
