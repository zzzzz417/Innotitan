import { useEffect, useMemo, useState } from 'react';
import { createSourceHash, useRenderArtifactStore } from '../../stores/renderArtifactStore';
import { useProjectStore } from '../../stores/projectStore';
import {
  createRenderThumbnailFileKey,
  getCachedRenderThumbnail,
  getOrCreateRenderThumbnail,
  getPersistedRenderThumbnail,
  persistRenderThumbnail,
} from '../../services/renderThumbnailService';
import { getProjectPreviewImageId } from '../../services/localAutoSave';

interface RenderThumbnailState {
  thumbnailSrc: string | null;
  isGenerating: boolean;
  isRendering: boolean;
}

export function useRenderThumbnail(fullPath: string, enabled = true): RenderThumbnailState {
  const projectRoot = useProjectStore((state) => state.projectRoot);
  const file = useProjectStore((state) => state.files[fullPath] ?? null);
  const sourceHash = useMemo(
    () => (enabled && file ? createSourceHash(file.content) : null),
    [enabled, file?.content]
  );
  const fileKey = file
    ? createRenderThumbnailFileKey({
        projectRoot,
        fullPath,
        fileId: file.id,
      })
    : null;
  const artifact = useRenderArtifactStore(
    (state) => state.latestSuccessfulByTarget[fullPath] ?? null
  );
  const artifactEntrySourceHash = artifact?.entrySourceHash ?? artifact?.sourceHash ?? null;
  const inFlightRequestId = useRenderArtifactStore(
    (state) => state.inFlightRequestIdByTarget[fullPath]
  );
  const [thumbnail, setThumbnail] = useState<{
    artifactId: string;
    sourceHash: string;
    src: string;
  } | null>(() => {
    if (!artifact || artifactEntrySourceHash !== sourceHash) return null;
    const cached = getCachedRenderThumbnail(artifact.artifactId);
    return cached
      ? { artifactId: artifact.artifactId, sourceHash: artifactEntrySourceHash, src: cached }
      : null;
  });
  const [failedArtifactId, setFailedArtifactId] = useState<string | null>(null);

  useEffect(() => {
    if (!fileKey || !sourceHash) {
      setThumbnail(null);
      setFailedArtifactId(null);
      return;
    }

    let isCurrent = true;
    const databaseId = file ? getProjectPreviewImageId(file.id) : null;
    // The local recovery snapshot can lose its record reference independently of IndexedDB
    // (for example after a quota-limited or cloud-restored save). The database also indexes the
    // stable file key, so always use that fallback and repair the reference after a match.
    void getPersistedRenderThumbnail(fileKey, sourceHash, databaseId, file?.id).then(
      (persisted) => {
        if (!isCurrent || !persisted) return;
        setThumbnail((current) => {
          if (
            current?.src &&
            current.sourceHash === sourceHash &&
            current.artifactId === artifact?.artifactId
          ) {
            return current;
          }
          return { artifactId: '', sourceHash, src: persisted };
        });
      }
    );
    return () => {
      isCurrent = false;
    };
  }, [artifact?.artifactId, file?.id, fileKey, sourceHash]);

  useEffect(() => {
    if (
      !artifact?.previewSrc ||
      !fileKey ||
      !sourceHash ||
      artifactEntrySourceHash !== sourceHash
    ) {
      return;
    }

    const cached = getCachedRenderThumbnail(artifact.artifactId);
    if (cached) {
      setThumbnail({ artifactId: artifact.artifactId, sourceHash, src: cached });
      void persistRenderThumbnail(fileKey, sourceHash, cached, file?.id);
      setFailedArtifactId(null);
      return;
    }

    let isCurrent = true;
    setFailedArtifactId(null);
    void getOrCreateRenderThumbnail(artifact)
      .then((src) => {
        if (isCurrent) {
          setThumbnail({ artifactId: artifact.artifactId, sourceHash, src });
          void persistRenderThumbnail(fileKey, sourceHash, src, file?.id);
          setFailedArtifactId(null);
        }
      })
      .catch(() => {
        if (isCurrent) {
          // Keep the pending placeholder when WebGL or the artifact URL is unavailable.
          setFailedArtifactId(artifact.artifactId);
        }
      });

    return () => {
      isCurrent = false;
    };
  }, [artifact, artifactEntrySourceHash, file?.id, fileKey, sourceHash]);

  return {
    thumbnailSrc: thumbnail?.sourceHash === sourceHash ? thumbnail.src : null,
    isGenerating: Boolean(
      artifact &&
      artifactEntrySourceHash === sourceHash &&
      (thumbnail?.sourceHash !== sourceHash || thumbnail.artifactId !== artifact.artifactId) &&
      failedArtifactId !== artifact.artifactId
    ),
    isRendering: inFlightRequestId !== undefined,
  };
}
