// 首页的模板：只留随应用带的工程模板，个人模板存在后端，桌面端没有。

import { useId, useState } from 'react';
import { TbChevronDown, TbLayoutGrid } from 'react-icons/tb';
import { Button } from '@ui/components/ui';
import { modelingTemplateListItems } from '@ui/services/modeling/templates';
import type { TemplateListItem } from '@ui/types/template';

interface WelcomeTemplateBrowserProps {
  isLoggedIn: boolean;
  onOpenTemplate: (template: TemplateListItem) => void;
}

export function WelcomeTemplateBrowser({ onOpenTemplate }: WelcomeTemplateBrowserProps) {
  const panelId = useId();
  const [expanded, setExpanded] = useState(false);
  return (
    <section className="border-t pt-4" style={{ borderColor: 'var(--border-subtle)' }}>
      <Button
        variant="ghost"
        size="sm"
        onClick={() => setExpanded((current) => !current)}
        aria-expanded={expanded}
        aria-controls={panelId}
        className="mx-auto flex gap-2"
      >
        <TbLayoutGrid size={15} aria-hidden />
        工程模板
        <TbChevronDown size={13} aria-hidden className={expanded ? 'rotate-180' : ''} />
      </Button>
      {expanded ? (
        <div id={panelId} className="mt-4 grid gap-3 md:grid-cols-2">
          {modelingTemplateListItems().map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => onOpenTemplate(item)}
              className="rounded-lg border p-4 text-left"
              style={{ backgroundColor: 'var(--bg-secondary)', borderColor: 'var(--border-primary)' }}
            >
              <div className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                {item.templateTitle}
              </div>
              {item.description ? (
                <div className="mt-1 text-xs leading-5" style={{ color: 'var(--text-secondary)' }}>
                  {item.description}
                </div>
              ) : null}
            </button>
          ))}
        </div>
      ) : null}
    </section>
  );
}
