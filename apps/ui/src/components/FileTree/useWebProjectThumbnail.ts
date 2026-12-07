import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useTheme } from '../../contexts/ThemeContext';
import { getPreviewSceneStyle } from '../../services/previewSceneConfig';
import {
  createWebProjectThumbnailFileKey,
  getWebProjectThumbnailScheduler,
  type WebProjectThumbnailStatus,
} from '../../services/webProjectThumbnailScheduler';
import { buildWebProjectThumbnailRevision } from '../../services/webProjectThumbnailRevision';
import { useRenderArtifactStore } from '../../stores/renderArtifactStore';
import { useProjectStore } from '../../stores/projectStore';
import { useSettings } from '../../stores/settingsStore';
import { useRenderThumbnail } from './useRenderThumbnail';

interface UseWebProjectThumbnailOptions {
  active?: boolean;
  enabled?: boolean;
}

export interface WebProjectThumbnailHookState {
  thumbnailSrc: string | null;
  status: WebProjectThumbnailStatus;
  isGenerating: boolean;
  isRendering: boolean;
  isStale: boolean;
  error: string | null;
  setVisibilityNode: (node: HTMLElement | null) => void;
  retry: () => void;
}

let nextRegistrationId = 1;

export function useWebProjectThumbnail(
  fullPath: string,
  options: UseWebProjectThumbnailOptions = {}
): WebProjectThumbnailHookState {
  const { active = false, enabled = true } = options;
  const { theme } = useTheme();
  const [settings] = useSettings();
  const files = useProjectStore((state) => state.files);
  const file = files[fullPath] ?? null;
  const artifact = useRenderArtifactStore(
    (state) => state.latestSuccessfulByTarget[fullPath] ?? null
  );
  const sceneStyle = useMemo(() => getPreviewSceneStyle(theme), [theme]);
  const [nearViewport, setNearViewport] = useState(false);
  const shouldPrepare = enabled && (active || nearViewport);
  const existingThumbnail = useRenderThumbnail(fullPath, shouldPrepare);
  const revision = useMemo(
    () =>
      shouldPrepare
        ? buildWebProjectThumbnailRevision(
            fullPath,
            files,
            sceneStyle,
            settings.viewer.showModelColors
          )
        : null,
    [files, fullPath, sceneStyle, settings.viewer.showModelColors, shouldPrepare]
  );
  const fileKey = file ? createWebProjectThumbnailFileKey(file.id, fullPath) : null;
  const scheduler = getWebProjectThumbnailScheduler();
  const registrationIdRef = useRef<string>();
  if (!registrationIdRef.current) {
    registrationIdRef.current = `web-project-thumbnail-${nextRegistrationId++}`;
  }
  const registrationId = registrationIdRef.current;
  const [visibilityNode, setVisibilityNode] = useState<HTMLElement | null>(null);

  const subscribe = useCallback(
    (listener: () => void) => scheduler.subscribe(listener),
    [scheduler]
  );
  const getSnapshot = useCallback(() => scheduler.getState(fileKey), [fileKey, scheduler]);
  const schedulerState = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  useEffect(
    () => () => {
      scheduler.unregister(registrationId);
    },
    [registrationId, scheduler]
  );

  useEffect(() => {
    if (!file || !fileKey || !revision) {
      scheduler.unregister(registrationId);
      return;
    }

    scheduler.register(registrationId, {
      fileKey,
      fileId: file.id,
      path: fullPath,
      revisionHash: revision.revisionHash,
      entrySourceHash: revision.entrySourceHash,
      sourceCode: revision.sourceCode,
      auxiliaryFiles: revision.auxiliaryFiles,
      isStandalone: revision.isStandalone,
      sceneStyle,
      useModelColors: settings.viewer.showModelColors,
      artifact,
      active,
      visible: active || nearViewport,
      enabled,
    });
  }, [
    active,
    nearViewport,
    artifact,
    enabled,
    file,
    fileKey,
    fullPath,
    registrationId,
    revision,
    sceneStyle,
    scheduler,
    settings.viewer.showModelColors,
  ]);

  useEffect(() => {
    if (!enabled) {
      setNearViewport(false);
      return;
    }
    if (active) {
      setNearViewport(true);
      return;
    }
    if (!visibilityNode) return;
    if (typeof IntersectionObserver === 'undefined') {
      setNearViewport(true);
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        setNearViewport(entries.some((entry) => entry.isIntersecting));
      },
      { rootMargin: '160px 0px' }
    );
    observer.observe(visibilityNode);
    return () => observer.disconnect();
  }, [active, enabled, registrationId, scheduler, visibilityNode]);

  const artifactMatchesRevision = Boolean(
    revision?.isStandalone &&
    artifact?.previewSrc &&
    (artifact.entrySourceHash ?? artifact.sourceHash) === revision.entrySourceHash &&
    artifact.useModelColors === settings.viewer.showModelColors &&
    JSON.stringify(artifact.sceneStyle) === JSON.stringify(sceneStyle)
  );
  const artifactThumbnail = artifactMatchesRevision ? existingThumbnail.thumbnailSrc : null;
  const thumbnailSrc = artifactThumbnail ?? schedulerState.thumbnailSrc;
  const status = artifactThumbnail ? 'fresh' : schedulerState.status;
  const isRendering = existingThumbnail.isRendering || status === 'rendering';
  const isGenerating =
    (artifactMatchesRevision && existingThumbnail.isGenerating) ||
    status === 'queued' ||
    status === 'rendering';
  const isStale = Boolean(
    !artifactThumbnail &&
    schedulerState.thumbnailSrc &&
    schedulerState.imageRevisionHash !== schedulerState.revisionHash
  );

  return {
    thumbnailSrc,
    status,
    isGenerating,
    isRendering,
    isStale,
    error: schedulerState.error,
    setVisibilityNode,
    retry: () => {
      if (fileKey) scheduler.retry(fileKey);
    },
  };
}
