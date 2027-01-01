// “文件 → 从模板新建”：随应用带的工程模板，选一个就建成新项目。

import { useEffect, useRef, useState } from 'react';
import { Button, Text } from '@ui/components/ui';
import { useI18n } from '@ui/i18n';
import { modelingTemplateListItems } from '@ui/services/modeling/templates';
import { openTemplateInEditor } from '@ui/services/templateSync';
import { setProjectDisplayName } from '@ui/stores/projectMetadataStore';
import { getProjectState } from '@ui/stores/projectStore';
import type { TemplateListItem } from '@ui/types/template';
import { uniqueName } from './projectNames';

let show: (() => void) | null = null;

export function openTemplateDialog(): void {
  show?.();
}

export function TemplateDialog() {
  const { locale } = useI18n();
  const [open, setOpen] = useState(false);
  const list = useRef<HTMLDivElement>(null);

  useEffect(() => {
    show = () => setOpen(true);
    return () => {
      show = null;
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const before = document.activeElement as HTMLElement | null;
    list.current?.querySelector('button')?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      before?.focus();
    };
  }, [open]);

  if (!open) return null;

  const en = locale === 'en';
  /** 模板的名字写成“中文 / English”。 */
  const title = (template: TemplateListItem) => {
    const [zh, english] = template.templateTitle.split(' / ');
    return (en && english) || zh!;
  };
  const create = (template: TemplateListItem) => {
    setOpen(false);
    openTemplateInEditor(template);
    const { files, renderTargetPath } = getProjectState();
    const id = renderTargetPath && files[renderTargetPath]?.id;
    if (id) setProjectDisplayName(id, uniqueName(title(template), id), { source: 'system' });
  };

  return (
    <div
      className="fixed inset-0 z-[9500] flex items-center justify-center px-4"
      style={{ backgroundColor: 'rgb(0 0 0 / 48%)' }}
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) setOpen(false);
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="template-dialog-title"
        data-testid="template-dialog"
        className="flex max-h-[80vh] w-full max-w-[520px] flex-col rounded-lg border p-5"
        style={{
          backgroundColor: 'var(--bg-secondary)',
          borderColor: 'var(--border-primary)',
          boxShadow: '0 24px 70px rgb(0 0 0 / 36%)',
        }}
      >
        <Text id="template-dialog-title" variant="section-heading" color="primary" weight="semibold">
          {en ? 'New from Template' : '从模板新建'}
        </Text>
        <div ref={list} className="mt-4 flex flex-col gap-2 overflow-y-auto">
          {modelingTemplateListItems().map((template) => (
            <button
              key={template.id}
              type="button"
              onClick={() => create(template)}
              className="rounded-lg border p-3 text-left hover:brightness-110"
              style={{ backgroundColor: 'var(--bg-primary)', borderColor: 'var(--border-primary)' }}
            >
              <div className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                {title(template)}
              </div>
              {template.description ? (
                <div className="mt-1 text-xs leading-5" style={{ color: 'var(--text-secondary)' }}>
                  {template.description}
                </div>
              ) : null}
            </button>
          ))}
        </div>
        <div className="mt-5 flex justify-end">
          <Button variant="secondary" onClick={() => setOpen(false)}>
            {en ? 'Cancel' : '取消'}
          </Button>
        </div>
      </div>
    </div>
  );
}
