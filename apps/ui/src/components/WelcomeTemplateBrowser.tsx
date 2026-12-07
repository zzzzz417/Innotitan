import { modelingTemplateListItems } from '../services/modeling/templates';
import { useEffect, useId, useMemo, useState } from 'react';
import { TbBraces, TbChevronDown, TbLayoutGrid } from 'react-icons/tb';
import { Button, Input, Label, Text } from './ui';
import { deleteTemplate, listMyTemplates, updateTemplate } from '../services/templateService';
import type { TemplateListItem } from '../types/template';
import { notifyError, notifySuccess } from '../utils/notifications';
import { t } from '../i18n';
import { getPlatform } from '../platform';
import { useAuthSession } from '../stores/authStore';

interface WelcomeTemplateBrowserProps {
  isLoggedIn: boolean;
  onOpenTemplate: (template: TemplateListItem) => void;
}

function normalizeCategory(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

function formatPublishStatus(status: TemplateListItem['publishStatus']): string {
  switch (status) {
    case 'PUBLISHED':
      return t('welcome.templates.statusPublished');
    case 'HIDDEN':
      return t('welcome.templates.statusHidden');
    default:
      return t('welcome.templates.statusDraft');
  }
}

function TemplateCard({
  item,
  onOpen,
  actions,
}: {
  item: TemplateListItem;
  onOpen: (template: TemplateListItem) => void;
  actions?: React.ReactNode;
}) {
  return (
    <div
      className="overflow-hidden rounded-lg border"
      style={{
        backgroundColor: 'var(--bg-secondary)',
        borderColor: 'var(--border-primary)',
      }}
    >
      {/* eslint-disable-next-line no-restricted-syntax -- template cards are full-width, multi-row preview surfaces; the shared Button component does not support this layout */}
      <button
        type="button"
        onClick={() => onOpen(item)}
        className="w-full p-4 text-left transition-colors hover:opacity-95"
        style={{
          backgroundColor: 'transparent',
        }}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1">
            <div
              className="break-words text-sm font-semibold"
              style={{ color: 'var(--text-primary)' }}
            >
              {item.templateTitle}
            </div>
            {item.description ? (
              <div
                className="break-words text-xs leading-5"
                style={{ color: 'var(--text-secondary)' }}
              >
                {item.description}
              </div>
            ) : null}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {item.category ? (
              <span
                className="max-w-24 truncate rounded-full px-2 py-0.5 text-[11px]"
                style={{
                  backgroundColor: 'var(--bg-tertiary)',
                  color: 'var(--text-secondary)',
                }}
              >
                {item.category}
              </span>
            ) : null}
            <span
              className="rounded-full px-2 py-0.5 text-[11px]"
              style={{
                backgroundColor: 'var(--bg-tertiary)',
                color: 'var(--accent-primary)',
              }}
            >
              {formatPublishStatus(item.publishStatus)}
            </span>
          </div>
        </div>
        <div
          className="mt-3 line-clamp-3 break-words rounded-md border px-3 py-2 font-mono text-[11px] leading-5"
          style={{
            backgroundColor: 'var(--bg-primary)',
            borderColor: 'var(--border-secondary)',
            color: 'var(--text-tertiary)',
          }}
        >
          {item.sourcePreview || item.sourceCode || '// empty'}
        </div>
        {item.updatedAt ? (
          <div className="mt-3 text-right text-[11px]" style={{ color: 'var(--text-tertiary)' }}>
            <span>{item.updatedAt || ''}</span>
          </div>
        ) : null}
      </button>
      {actions ? (
        <div
          className="border-t px-4 py-3"
          style={{
            borderColor: 'var(--border-primary)',
            backgroundColor: 'color-mix(in srgb, var(--bg-tertiary) 60%, transparent)',
          }}
        >
          {actions}
        </div>
      ) : null}
    </div>
  );
}

export function WelcomeTemplateBrowser({
  isLoggedIn,
  onOpenTemplate,
}: WelcomeTemplateBrowserProps) {
  const ownerId = useAuthSession()?.user.userId;
  const panelId = useId();
  const [expanded, setExpanded] = useState(false);
  const [myTemplates, setMyTemplates] = useState<TemplateListItem[]>([]);
  const [templatesOwnerId, setTemplatesOwnerId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [editingTemplateId, setEditingTemplateId] = useState<number | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editCategory, setEditCategory] = useState('');
  const [busyActionKey, setBusyActionKey] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [reloadToken, setReloadToken] = useState(0);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setMyTemplates([]);
    setTemplatesOwnerId(null);
    setSearchQuery('');
    setEditingTemplateId(null);
    setError(null);
  }, [ownerId, isLoggedIn]);

  useEffect(() => {
    if (!expanded || !isLoggedIn) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    void listMyTemplates()
      .then((items) => {
        if (!cancelled) {
          setMyTemplates(items);
          setTemplatesOwnerId(ownerId ?? null);
        }
      })
      .catch((reason) => {
        if (!cancelled)
          setError(reason instanceof Error ? reason.message : t('welcome.templates.empty'));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [expanded, isLoggedIn, ownerId, reloadToken]);

  const filteredItems = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    const ownedTemplates = templatesOwnerId === ownerId ? myTemplates : [];
    return ownedTemplates.filter((item) =>
      [item.templateTitle, item.description ?? '', item.category ?? ''].some((value) =>
        value.toLowerCase().includes(query)
      )
    );
  }, [myTemplates, ownerId, searchQuery, templatesOwnerId]);

  const startRename = (item: TemplateListItem) => {
    setEditingTemplateId(item.id);
    setEditTitle(item.templateTitle);
    setEditCategory(item.category ?? '');
    setError(null);
  };

  const cancelRename = () => {
    setEditingTemplateId(null);
    setEditTitle('');
    setEditCategory('');
    setError(null);
  };

  const updateMyTemplate = (nextItem: TemplateListItem) => {
    setMyTemplates((current) => current.map((item) => (item.id === nextItem.id ? nextItem : item)));
  };

  const handleSaveTemplate = async (item: TemplateListItem) => {
    const title = editTitle.trim();
    const category = normalizeCategory(editCategory);
    if (!title) {
      setError(t('welcome.templates.nameRequired'));
      return;
    }

    setBusyActionKey(`save-${item.id}`);
    setError(null);
    try {
      const updated = await updateTemplate(item.id, {
        templateTitle: title,
        description: item.description ?? undefined,
        category: category ?? undefined,
        sourceCode: item.sourceCode,
      });
      updateMyTemplate(updated);
      notifySuccess(t('welcome.templates.updateSuccess', { title: updated.templateTitle }));
      cancelRename();
    } catch (err) {
      const normalized = notifyError({
        operation: 'template-update',
        error: err,
        displayMessage: t('welcome.templates.updateFailure'),
      });
      setError(normalized.message);
    } finally {
      setBusyActionKey(null);
    }
  };

  const handleDeleteTemplate = async (item: TemplateListItem) => {
    const confirmed = await getPlatform().confirm(
      t('welcome.templates.deleteConfirm', { title: item.templateTitle }),
      {
        title: t('common.delete'),
        kind: 'warning',
        okLabel: t('common.delete'),
        cancelLabel: t('common.cancel'),
      }
    );
    if (!confirmed) {
      return;
    }

    setBusyActionKey(`delete-${item.id}`);
    setError(null);
    try {
      await deleteTemplate(item.id);
      setMyTemplates((current) => current.filter((template) => template.id !== item.id));
      if (editingTemplateId === item.id) {
        cancelRename();
      }
      notifySuccess(t('welcome.templates.deleteSuccess', { title: item.templateTitle }));
    } catch (err) {
      const normalized = notifyError({
        operation: 'template-delete',
        error: err,
        displayMessage: t('welcome.templates.deleteFailure'),
      });
      setError(normalized.message);
    } finally {
      setBusyActionKey(null);
    }
  };

  return (
    <section
      className="border-t pt-4"
      style={{ borderColor: 'var(--border-subtle)' }}
      data-testid="welcome-personal-templates"
    >
      <Button
        variant="ghost"
        size="sm"
        onClick={() => setExpanded((current) => !current)}
        aria-expanded={expanded}
        aria-controls={panelId}
        className="mx-auto flex gap-2"
      >
        <TbLayoutGrid size={15} aria-hidden />
        {t('welcome.templates.mineTab')}
        <TbChevronDown size={13} aria-hidden className={expanded ? 'rotate-180' : ''} />
      </Button>
      {expanded ? (
        <div id={panelId} className="mt-4 space-y-4">
          <section
            aria-label="工程模板 / Engineering templates"
            className="space-y-3"
            data-testid="modeling-template-library"
          >
            <h3 className="text-sm font-semibold">工程模板 / Engineering templates</h3>
            <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
              电子外壳、机械支架与转接板 · 参数可调 · 尺寸为待确认示例
            </p>
            <div className="grid gap-3 md:grid-cols-2">
              {modelingTemplateListItems().map((item) => (
                <TemplateCard key={item.id} item={item} onOpen={onOpenTemplate} />
              ))}
            </div>
          </section>
          {!isLoggedIn ? (
            <div
              className="rounded-lg border px-4 py-5 text-center"
              style={{
                backgroundColor: 'var(--bg-secondary)',
                borderColor: 'var(--border-primary)',
              }}
            >
              <TbBraces className="mx-auto mb-2 size-5" style={{ color: 'var(--text-tertiary)' }} />
              <Text variant="body">{t('welcome.templates.loginRequired')}</Text>
            </div>
          ) : (
            <>
              {templatesOwnerId === ownerId && myTemplates.length > 0 ? (
                <div className="space-y-2">
                  <Label htmlFor="template-search-input">{t('welcome.templates.searchMine')}</Label>
                  <Input
                    id="template-search-input"
                    data-testid="template-search-input"
                    value={searchQuery}
                    onChange={(event) => setSearchQuery(event.target.value)}
                    placeholder={t('welcome.templates.searchMinePlaceholder')}
                  />
                </div>
              ) : null}
              {loading ? (
                <div role="status">
                  <Text variant="caption" color="secondary">
                    {t('welcome.templates.loading')}
                  </Text>
                </div>
              ) : null}
              {error ? (
                <div
                  role="alert"
                  className="flex flex-wrap items-center gap-3 rounded-lg border px-4 py-3 text-sm"
                  style={{ borderColor: 'var(--border-primary)', color: 'var(--color-error)' }}
                >
                  <span>{error}</span>
                  <Button
                    size="sm"
                    onClick={() => setReloadToken((value) => value + 1)}
                    disabled={loading}
                  >
                    {t('common.refresh')}
                  </Button>
                </div>
              ) : !loading && filteredItems.length === 0 ? (
                <Text variant="body" color="secondary" className="py-4 text-center">
                  {searchQuery.trim()
                    ? t('welcome.templates.noMatches')
                    : t('welcome.templates.emptyMine')}
                </Text>
              ) : !loading ? (
                <div className="grid gap-3 md:grid-cols-2">
                  {filteredItems.map((item) => (
                    <TemplateCard
                      key={item.id}
                      item={item}
                      onOpen={onOpenTemplate}
                      actions={
                        editingTemplateId === item.id ? (
                          <div className="space-y-3">
                            <div className="space-y-2">
                              <Label htmlFor={`template-rename-input-${item.id}`}>
                                {t('welcome.templates.name')}
                              </Label>
                              <Input
                                id={`template-rename-input-${item.id}`}
                                data-testid={`template-rename-input-${item.id}`}
                                value={editTitle}
                                onChange={(event) => setEditTitle(event.target.value)}
                                disabled={busyActionKey === `save-${item.id}`}
                              />
                            </div>
                            <div className="space-y-2">
                              <Label htmlFor={`template-category-input-${item.id}`}>
                                {t('welcome.templates.category')}
                              </Label>
                              <Input
                                id={`template-category-input-${item.id}`}
                                data-testid={`template-category-input-${item.id}`}
                                value={editCategory}
                                onChange={(event) => setEditCategory(event.target.value)}
                                placeholder={t('welcome.templates.categoryPlaceholder')}
                                disabled={busyActionKey === `save-${item.id}`}
                              />
                            </div>
                            <div className="flex flex-wrap gap-2">
                              <Button
                                size="sm"
                                variant="primary"
                                onClick={() => void handleSaveTemplate(item)}
                                disabled={busyActionKey === `save-${item.id}`}
                                data-testid={`save-template-${item.id}`}
                              >
                                {busyActionKey === `save-${item.id}`
                                  ? t('welcome.templates.saving')
                                  : t('welcome.templates.save')}
                              </Button>
                              <Button
                                size="sm"
                                variant="secondary"
                                onClick={cancelRename}
                                disabled={busyActionKey === `save-${item.id}`}
                              >
                                {t('common.cancel')}
                              </Button>
                            </div>
                          </div>
                        ) : (
                          <div className="flex flex-wrap gap-2">
                            <Button
                              size="sm"
                              variant="secondary"
                              onClick={() => startRename(item)}
                              disabled={busyActionKey !== null}
                              data-testid={`rename-template-${item.id}`}
                            >
                              {t('welcome.templates.rename')}
                            </Button>
                            <Button
                              size="sm"
                              variant="danger"
                              onClick={() => void handleDeleteTemplate(item)}
                              disabled={busyActionKey !== null}
                              data-testid={`delete-template-${item.id}`}
                            >
                              {busyActionKey === `delete-${item.id}`
                                ? t('welcome.templates.deleting')
                                : t('common.delete')}
                            </Button>
                          </div>
                        )
                      }
                    />
                  ))}
                </div>
              ) : null}
            </>
          )}
        </div>
      ) : null}
    </section>
  );
}
