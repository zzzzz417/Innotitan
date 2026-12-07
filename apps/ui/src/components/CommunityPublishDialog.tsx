import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { TbArrowLeft, TbBox, TbLoader2, TbX } from 'react-icons/tb';
import { Button, IconButton, Input, Label, Text } from './ui';
import { createCommunityModel } from '../services/communityService';
import { notifyError, notifySuccess } from '../utils/notifications';
import './CommunityPage.css';
import './CommunityPublishDialog.css';
import { useTheme } from '../contexts/ThemeContext';
import { isLightTheme } from '../themes';
import type { CommunityImageTheme } from '../types/community';
import { getAuthSession } from '../stores/authStore';
import {
  captureCommunityPublicationImages,
  uploadCommunityPublicationImages,
  type CommunityPublicationImage,
  type CommunityPublicationImageContext,
} from '../services/communityPublicationImages';

import {
  readCommunityIntroductionImages,
  uploadCommunityIntroductionImages,
  type CommunityIntroductionImage,
} from '../services/communityIntroductionImages';

interface CommunityPublishDialogProps {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  sourceCode: string;
  files: Record<string, string>;
  renderTarget: string | null;
  projectId?: string | null;
  snapshotError?: string;
  onPublished?: () => void;
  onBack?: () => void;
  previewContext?: CommunityPublicationImageContext;
}

interface PublishSnapshot {
  sourceCode: string;
  files: Record<string, string>;
  renderTarget: string | null;
  projectId?: string | null;
}

function parseTags(value: string): string[] {
  return [
    ...new Set(
      value
        .split(/[,，]/)
        .map((tag) => tag.trim())
        .filter(Boolean)
    ),
  ];
}

function defaultTitle(value: string): string {
  return (value.split(/[\\/]/).pop() || '').replace(/\.scad$/i, '').trim();
}

export function CommunityPublishDialog({
  isOpen,
  onClose,
  title: initialTitle,
  sourceCode,
  files,
  renderTarget,
  projectId,
  snapshotError = '',
  onPublished,
  onBack,
  previewContext,
}: CommunityPublishDialogProps) {
  const { theme } = useTheme();
  const [imageTheme, setImageTheme] = useState<CommunityImageTheme>(() =>
    isLightTheme(theme) ? 'light' : 'dark'
  );
  const [title, setTitle] = useState(() => defaultTitle(initialTitle));
  const [description, setDescription] = useState('');
  const [category, setCategory] = useState('');
  const [tags, setTags] = useState('');
  const [isPublishing, setIsPublishing] = useState(false);
  const [publishError, setPublishError] = useState('');
  const [sourceError, setSourceError] = useState(snapshotError);
  const [images, setImages] = useState<CommunityPublicationImage[]>([]);
  const [imageError, setImageError] = useState('');
  const [introductionImages, setIntroductionImages] = useState<CommunityIntroductionImage[]>([]);
  const [introductionError, setIntroductionError] = useState('');
  const [readingImages, setReadingImages] = useState(false);
  const readingImagesRef = useRef(false);
  const introductionGeneration = useRef(0);
  const uploadedIntroductionImages = useRef(new Map<CommunityIntroductionImage, string>());
  const [capturingImages, setCapturingImages] = useState(true);
  const [imageAttempt, setImageAttempt] = useState(0);
  const [imageInput, setImageInput] = useState<{
    snapshot: PublishSnapshot & { error: string };
    context: CommunityPublicationImageContext;
  } | null>(null);
  const uploadedImages = useRef(new Map<CommunityPublicationImage, string>());
  const [snapshot, setSnapshot] = useState<PublishSnapshot>({
    sourceCode,
    files: { ...files },
    renderTarget,
    projectId,
  });
  const latestPropsRef = useRef({
    initialTitle,
    sourceCode,
    files,
    renderTarget,
    projectId,
    snapshotError,
    previewContext,
  });
  latestPropsRef.current = {
    initialTitle,
    sourceCode,
    files,
    renderTarget,
    projectId,
    snapshotError,
    previewContext,
  };
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const publishingRef = useRef(false);
  const publicationController = useRef<AbortController | null>(null);
  const activeRef = useRef(true);
  const ownerRef = useRef(getAuthSession()?.user.userId ?? null);
  useEffect(() => {
    activeRef.current = true;
    return () => {
      activeRef.current = false;
      publicationController.current?.abort();
    };
  }, []);
  const shellRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!isOpen) return;
    const current = latestPropsRef.current;
    ownerRef.current = getAuthSession()?.user.userId ?? null;
    setTitle(defaultTitle(current.initialTitle));
    setDescription('');
    setIntroductionImages([]);
    setIntroductionError('');
    uploadedIntroductionImages.current.clear();
    const generation = ++introductionGeneration.current;
    readingImagesRef.current = false;
    setReadingImages(false);
    setCategory('');
    setTags('');
    setPublishError('');
    setSourceError(current.snapshotError);
    setSnapshot({
      sourceCode: current.sourceCode,
      files: { ...current.files },
      renderTarget: current.renderTarget,
      projectId: current.projectId,
    });
    setImageInput({
      snapshot: {
        sourceCode: current.sourceCode,
        files: { ...current.files },
        renderTarget: current.renderTarget,
        error: current.snapshotError,
      },
      context: {
        ...current.previewContext,
        renderFiles: current.previewContext?.renderFiles
          ? { ...current.previewContext.renderFiles }
          : undefined,
      },
    });
    const previousFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    titleRef.current?.focus();
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        if (!publishingRef.current) onCloseRef.current();
        return;
      }
      if (event.key !== 'Tab') return;
      const controls = shellRef.current?.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])'
      );
      if (!controls?.length) {
        event.preventDefault();
        shellRef.current?.focus();
        return;
      }
      const first = controls[0];
      const last = controls[controls.length - 1];
      const outside = !shellRef.current?.contains(document.activeElement);
      if (event.shiftKey && (document.activeElement === first || outside)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (document.activeElement === last || outside)) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', handleKeyDown, true);
    return () => {
      document.removeEventListener('keydown', handleKeyDown, true);
      introductionGeneration.current = generation + 1;
      publicationController.current?.abort();
      previousFocus?.focus();
    };
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen || !imageInput) return;
    const controller = new AbortController();
    setImages([]);
    setImageError('');
    setCapturingImages(true);
    uploadedImages.current.clear();
    void captureCommunityPublicationImages(
      imageInput.snapshot,
      imageInput.context,
      controller.signal
    )
      .then((captured) => {
        if (!controller.signal.aborted) setImages(captured);
      })
      .catch((error) => {
        if (!controller.signal.aborted)
          setImageError(error instanceof Error ? error.message : '模型截图失败，请重试。');
      })
      .finally(() => {
        if (!controller.signal.aborted) setCapturingImages(false);
      });
    return () => controller.abort();
  }, [isOpen, imageInput, imageAttempt]);

  const displayedImages = images.filter((image) => (image.theme ?? 'light') === imageTheme);
  const fileCount = Object.keys(snapshot.files).length;
  const codeSize = useMemo(
    () =>
      Object.values(snapshot.files).reduce(
        (total, content) => total + new TextEncoder().encode(content).length,
        0
      ) || new TextEncoder().encode(snapshot.sourceCode).length,
    [snapshot]
  );
  const parsedTags = useMemo(() => parseTags(tags), [tags]);
  const validationError =
    sourceError ||
    (!title.trim()
      ? '请输入模型名称。'
      : title.trim().length > 160
        ? '模型名称不能超过 160 个字。'
        : description.trim().length > 2000
          ? '简介不能超过 2000 个字。'
          : category.trim().length > 80
            ? '分类不能超过 80 个字。'
            : parsedTags.length > 20
              ? '最多添加 20 个标签。'
              : parsedTags.some((tag) => tag.length > 40)
                ? '每个标签不能超过 40 个字。'
                : !snapshot.sourceCode.trim()
                  ? '当前模型没有可发布的源码，请先完成模型。'
                  : '');

  async function addIntroductionImages(files: File[]) {
    if (readingImagesRef.current || publishingRef.current) return;
    readingImagesRef.current = true;
    const generation = introductionGeneration.current;
    setReadingImages(true);
    setIntroductionError('');
    try {
      const added = await readCommunityIntroductionImages(files, introductionImages.length);
      if (activeRef.current && generation === introductionGeneration.current)
        setIntroductionImages((current) => [...current, ...added]);
    } catch (error) {
      if (activeRef.current && generation === introductionGeneration.current)
        setIntroductionError(error instanceof Error ? error.message : '图片读取失败');
    } finally {
      if (activeRef.current && generation === introductionGeneration.current) {
        readingImagesRef.current = false;
        setReadingImages(false);
      }
    }
  }

  if (!isOpen) return null;

  const requestClose = () => {
    if (!publishingRef.current) onCloseRef.current();
  };

  const publish = async () => {
    if (
      validationError ||
      publishingRef.current ||
      readingImagesRef.current ||
      capturingImages ||
      !images.length
    )
      return;
    if ((getAuthSession()?.user.userId ?? null) !== ownerRef.current) {
      setPublishError('登录状态已改变，请关闭后重新发布。');
      return;
    }
    publishingRef.current = true;
    const controller = new AbortController();
    publicationController.current = controller;
    setIsPublishing(true);
    setPublishError('');
    try {
      const assertOwner = () => {
        if (controller.signal.aborted) throw new DOMException('发布已取消', 'AbortError');
        if (!activeRef.current || (getAuthSession()?.user.userId ?? null) !== ownerRef.current)
          throw new Error('登录状态已改变，请关闭后重新发布。');
      };
      const previewImages = await uploadCommunityPublicationImages(
        images,
        uploadedImages.current,
        assertOwner,
        controller.signal
      );
      const introductionImageAssetIds = await uploadCommunityIntroductionImages(
        introductionImages,
        uploadedIntroductionImages.current,
        assertOwner,
        controller.signal
      );
      assertOwner();
      await createCommunityModel({
        title: title.trim(),
        description: description.trim() || undefined,
        category: category.trim() || undefined,
        tags: parsedTags,
        ...snapshot,
        projectId: snapshot.projectId || null,
        previewImages,
        ...(introductionImageAssetIds.length ? { introductionImageAssetIds } : {}),
      });
      if (
        controller.signal.aborted ||
        !activeRef.current ||
        (getAuthSession()?.user.userId ?? null) !== ownerRef.current
      )
        return;
      notifySuccess('模型已提交到社区，等待管理员审核');
      if (onPublished) onPublished();
      else onCloseRef.current();
    } catch (reason) {
      if (!activeRef.current || (getAuthSession()?.user.userId ?? null) !== ownerRef.current)
        return;
      setPublishError(reason instanceof Error ? reason.message : '发布失败，请稍后重试');
      notifyError({
        operation: 'community-publish',
        error: reason,
        fallbackMessage: '发布失败，请稍后重试',
      });
    } finally {
      if (publicationController.current === controller) publicationController.current = null;
      publishingRef.current = false;
      setIsPublishing(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center overflow-y-auto p-4"
      style={{ backgroundColor: 'rgba(0, 0, 0, 0.55)', backdropFilter: 'blur(4px)' }}
      onClick={requestClose}
    >
      <div
        ref={shellRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="community-publish-heading"
        aria-describedby="community-publish-note"
        aria-busy={isPublishing}
        tabIndex={-1}
        className="community-publish-shell flex max-h-[calc(100dvh-2rem)] w-full community-publish-wide flex-col overflow-hidden rounded-xl shadow-2xl"
        style={{
          backgroundColor: 'var(--bg-secondary)',
          border: '1px solid var(--border-primary)',
        }}
        onClick={(event) => event.stopPropagation()}
      >
        <div
          className="flex shrink-0 items-center justify-between border-b px-5 py-4"
          style={{ borderColor: 'var(--border-primary)' }}
        >
          <div className="flex items-center gap-2">
            <TbBox size={17} style={{ color: 'var(--accent-primary)' }} />
            <Text id="community-publish-heading" variant="section-heading" weight="medium">
              发布到社区
            </Text>
          </div>
          <IconButton
            size="sm"
            title="关闭"
            aria-label="关闭"
            onClick={requestClose}
            disabled={isPublishing}
          >
            <TbX size={16} />
          </IconButton>
        </div>
        <form
          className="flex min-h-0 flex-1 flex-col overflow-hidden"
          onSubmit={(event) => {
            event.preventDefault();
            void publish();
          }}
        >
          <div className="community-publication-content min-h-0 flex-1 overflow-y-auto overscroll-contain">
            <section aria-label="模型展示图片" className="community-publication-media">
              <div className="community-publication-media-heading">
                <Text variant="body" weight="medium">
                  展示图片
                </Text>
                <div className="community-publication-theme" role="group" aria-label="图片主题">
                  {(['light', 'dark'] as const).map((value) => (
                    <Button
                      variant="secondary"
                      size="sm"
                      isActive={imageTheme === value}
                      key={value}
                      type="button"
                      aria-pressed={imageTheme === value}
                      onClick={() => setImageTheme(value)}
                    >
                      {value === 'light' ? '浅色' : '深色'}
                    </Button>
                  ))}
                </div>
              </div>
              {capturingImages ? (
                <div className="community-publication-image-status" role="status">
                  <TbLoader2 className="animate-spin" size={24} />
                  <Text variant="caption">正在生成模型封面和三视图…</Text>
                </div>
              ) : imageError ? (
                <div role="alert" className="community-publication-image-status">
                  <Text variant="caption">{imageError}</Text>
                  <Button variant="secondary" onClick={() => setImageAttempt((value) => value + 1)}>
                    重新截图
                  </Button>
                </div>
              ) : (
                <div className="community-publication-images">
                  {displayedImages.map((image) => (
                    <figure
                      key={`${image.theme}:${image.view}`}
                      className={`community-publication-image ${image.view === 'isometric' ? 'community-publication-image-cover' : ''}`}
                      style={{ borderColor: 'var(--border-subtle)' }}
                    >
                      <img
                        src={image.dataUrl}
                        alt={
                          { isometric: '立体封面', front: '正面', right: '右侧', top: '顶部' }[
                            image.view
                          ]
                        }
                        className="aspect-[4/3] w-full object-contain"
                      />
                      <figcaption
                        className="py-1 text-center text-xs"
                        style={{ color: 'var(--text-secondary)' }}
                      >
                        {
                          { isometric: '封面', front: '正面', right: '右侧', top: '顶部' }[
                            image.view
                          ]
                        }
                      </figcaption>
                    </figure>
                  ))}
                </div>
              )}
              <p className="community-publication-image-note">随社区主题自动切换，保留模型原色。</p>
            </section>
            <div className="community-publication-fields">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="community-publish-title" className="mb-0">
                    模型名称
                  </Label>
                  <Input
                    id="community-publish-title"
                    ref={titleRef}
                    maxLength={160}
                    required
                    value={title}
                    onChange={(event) => setTitle(event.target.value)}
                    disabled={isPublishing}
                    placeholder="给你的模型起个名字"
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="community-publish-category" className="mb-0">
                    分类
                  </Label>
                  <Input
                    id="community-publish-category"
                    maxLength={80}
                    value={category}
                    onChange={(event) => setCategory(event.target.value)}
                    disabled={isPublishing}
                    placeholder="例如：机械结构"
                  />
                </div>
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="community-publish-description" className="mb-0">
                  简介
                </Label>
                <textarea
                  id="community-publish-description"
                  maxLength={2000}
                  value={description}
                  onChange={(event) => setDescription(event.target.value)}
                  disabled={isPublishing}
                  rows={3}
                  placeholder="介绍用途、尺寸、制作方式，或其他人使用时需要注意的地方…"
                  className="w-full resize-y rounded-lg border px-3 py-2 text-sm outline-none focus:ring-2"
                  style={
                    {
                      backgroundColor: 'var(--bg-primary)',
                      borderColor: 'var(--border-primary)',
                      color: 'var(--text-primary)',
                      '--tw-ring-color': 'var(--accent-primary)',
                    } as CSSProperties
                  }
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="community-publish-tags" className="mb-0">
                  标签 <span style={{ color: 'var(--text-tertiary)' }}>（用逗号分隔）</span>
                </Label>
                <Input
                  id="community-publish-tags"
                  value={tags}
                  onChange={(event) => setTags(event.target.value)}
                  disabled={isPublishing}
                  placeholder="参数化, 打印, 外壳"
                  aria-describedby="community-publish-tags-hint"
                />
                <Text id="community-publish-tags-hint" variant="caption">
                  最多 20 个标签，每个不超过 40 个字；支持中英文逗号。
                </Text>
              </div>
              <section className="community-introduction-upload" aria-label="介绍图片">
                <div className="community-introduction-heading">
                  <Label className="mb-0">
                    介绍图片 <span>（可选，{introductionImages.length}/5）</span>
                  </Label>
                  <label className="community-introduction-picker">
                    {readingImages ? '读取中…' : '添加图片'}
                    <input
                      aria-label="上传介绍图片"
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      multiple
                      disabled={isPublishing || readingImages || introductionImages.length >= 5}
                      onChange={(event) => {
                        const selected = Array.from(event.target.files ?? []);
                        event.target.value = '';
                        if (selected.length) void addIntroductionImages(selected);
                      }}
                    />
                  </label>
                </div>
                <Text variant="caption">
                  可上传实物照片、装配步骤或使用说明；最多 5 张，每张不超过 2 MiB，支持 PNG / JPEG /
                  WebP。
                </Text>
                {introductionImages.length ? (
                  <div className="community-introduction-thumbnails">
                    {introductionImages.map((image, index) => (
                      <figure key={index}>
                        <img src={image.dataUrl} alt={`介绍图片 ${index + 1}`} />
                        <IconButton
                          size="sm"
                          type="button"
                          aria-label={`移除介绍图片 ${index + 1}`}
                          disabled={isPublishing || readingImages}
                          onClick={() =>
                            setIntroductionImages((current) =>
                              current.filter((_, position) => position !== index)
                            )
                          }
                        >
                          <TbX size={14} />
                        </IconButton>
                        <figcaption>{image.filename}</figcaption>
                      </figure>
                    ))}
                  </div>
                ) : null}
                {introductionError ? (
                  <p role="alert" style={{ color: 'var(--color-error)' }}>
                    {introductionError}
                  </p>
                ) : null}
              </section>
              <div
                id="community-publish-note"
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs"
                style={{
                  backgroundColor: 'var(--bg-primary)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-tertiary)',
                }}
              >
                <span>发布当前模型及其依赖文件，管理员审核后在社区展示。</span>
                <span className="shrink-0">
                  {fileCount} 个文件 · {(codeSize / 1024).toFixed(1)} KB
                </span>
              </div>
              {validationError || publishError ? (
                <p role="alert" className="text-sm" style={{ color: 'var(--color-error)' }}>
                  {validationError || publishError}
                </p>
              ) : null}
            </div>
          </div>
          <div
            className="community-publication-footer flex shrink-0 items-center justify-end gap-2 border-t px-5 py-3"
            style={{ borderColor: 'var(--border-primary)' }}
          >
            {onBack ? (
              <Button variant="ghost" className="mr-auto" onClick={onBack} disabled={isPublishing}>
                <TbArrowLeft size={16} /> 重新选择模型
              </Button>
            ) : null}
            <Button variant="ghost" onClick={requestClose} disabled={isPublishing}>
              取消
            </Button>
            <Button
              variant="primary"
              type="submit"
              disabled={
                Boolean(validationError) ||
                isPublishing ||
                readingImages ||
                capturingImages ||
                !images.length
              }
            >
              {isPublishing ? <TbLoader2 className="animate-spin" size={15} /> : null}
              {isPublishing ? '提交中…' : '提交审核'}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}
