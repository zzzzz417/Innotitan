import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { IDockviewPanelHeaderProps } from 'dockview';
import type { IconType } from 'react-icons';
import { TbAdjustmentsHorizontal, TbCode, TbEye, TbSparkles, TbTerminal2 } from 'react-icons/tb';
import {
  panelComponents,
  WorkspaceAiConversationContent,
  WorkspaceFloatingCustomizer,
  WorkspacePreviewContent,
} from '../../../ui/src/components/panels/PanelComponents';
import { useWorkspace } from '../../../ui/src/contexts/WorkspaceContext';
import { t } from '../../../ui/src/i18n';

export {
  panelComponents,
  WorkspaceAiConversationContent,
  WorkspaceFloatingCustomizer,
  WorkspacePreviewContent,
};

export interface PanelTypeInfo {
  id: string;
  label: string;
  icon: IconType;
}

// eslint-disable-next-line react-refresh/only-export-components
export function getPanelTypes(): PanelTypeInfo[] {
  return [
    { id: 'editor', label: t('panel.editor'), icon: TbCode },
    { id: 'preview', label: t('panel.preview'), icon: TbEye },
    { id: 'customizer', label: t('panel.customizer'), icon: TbAdjustmentsHorizontal },
    { id: 'ai-chat', label: 'AI', icon: TbSparkles },
    { id: 'console', label: t('panel.console'), icon: TbTerminal2 },
  ];
}

export const WorkspaceTab: React.FC<IDockviewPanelHeaderProps> = (props) => {
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuPosition, setMenuPosition] = useState<{ left: number; top: number } | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const panelTypes = getPanelTypes();

  const panelId = props.api.id;
  const currentType =
    panelTypes.find((type) => type.id === panelId) ??
    panelTypes.find((type) => panelId.startsWith(type.id));
  const Icon = currentType?.icon;

  const { previewKind } = useWorkspace();
  const isPreviewPanel = currentType?.id === 'preview';
  const dimensionLabel = isPreviewPanel ? (previewKind === 'svg' ? '2D' : '3D') : null;
  const translatedTitle =
    currentType?.id === 'preview'
      ? t('panel.preview')
      : currentType?.id === 'console'
        ? t('panel.console')
        : currentType?.id === 'editor'
          ? t('panel.editor')
          : currentType?.id === 'customizer'
            ? t('panel.customizer')
            : props.api.title;

  const updateMenuPosition = useCallback(() => {
    const rect = buttonRef.current?.getBoundingClientRect();
    if (!rect) return;

    setMenuPosition({
      left: Math.max(8, rect.left),
      top: rect.bottom + 4,
    });
  }, []);

  const handleTypeChange = useCallback(
    (newTypeId: string) => {
      setMenuOpen(false);
      const newType = panelTypes.find((type) => type.id === newTypeId);
      if (!newType) return;

      const containerApi = props.containerApi;
      const groupId = props.api.group.api.id;
      const oldId = props.api.id;

      const panel = containerApi.getPanel(oldId);
      if (!panel) return;

      containerApi.removePanel(panel);
      containerApi.addPanel({
        id: `${newTypeId}-${Date.now()}`,
        component: newTypeId,
        title: newType.label,
        position: { referenceGroup: groupId },
      });
    },
    [panelTypes, props.api, props.containerApi]
  );

  useEffect(() => {
    if (!menuOpen) return;

    updateMenuPosition();

    const handlePointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (menuRef.current?.contains(target) || buttonRef.current?.contains(target)) return;
      setMenuOpen(false);
    };

    document.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('resize', updateMenuPosition);
    window.addEventListener('scroll', updateMenuPosition, true);

    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('resize', updateMenuPosition);
      window.removeEventListener('scroll', updateMenuPosition, true);
    };
  }, [menuOpen, updateMenuPosition]);

  const menu =
    menuOpen && menuPosition
      ? createPortal(
          <div
            ref={menuRef}
            style={{
              position: 'fixed',
              top: menuPosition.top,
              left: menuPosition.left,
              zIndex: 10000,
              background: 'var(--bg-secondary)',
              border: '1px solid var(--border-primary)',
              borderRadius: 'var(--radius-md)',
              boxShadow: '0 12px 30px rgb(0 0 0 / 22%)',
              minWidth: '160px',
              padding: '4px 0',
            }}
          >
            {/* eslint-disable no-restricted-syntax -- panel-type menu items use raw buttons to match the compact dockview tab switcher geometry */}
            {panelTypes.map((type) => (
              <button
                key={type.id}
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  handleTypeChange(type.id);
                }}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '8px',
                  width: '100%',
                  padding: '6px 12px',
                  background: type.id === currentType?.id ? 'var(--bg-tertiary)' : 'transparent',
                  border: 'none',
                  color:
                    type.id === currentType?.id ? 'var(--text-primary)' : 'var(--text-secondary)',
                  fontSize: '0.8rem',
                  cursor: 'pointer',
                  textAlign: 'left',
                  fontFamily: 'inherit',
                }}
                onMouseEnter={(e) => {
                  if (type.id !== currentType?.id) {
                    e.currentTarget.style.background = 'var(--bg-tertiary)';
                  }
                }}
                onMouseLeave={(e) => {
                  if (type.id !== currentType?.id) {
                    e.currentTarget.style.background = 'transparent';
                  }
                }}
              >
                <span
                  style={{
                    width: '16px',
                    textAlign: 'center',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  <type.icon size={14} />
                </span>
                <span>{type.label}</span>
              </button>
            ))}
            {/* eslint-enable no-restricted-syntax */}
          </div>,
          document.body
        )
      : null;

  return (
    <div
      className="workspace-tab"
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: '4px',
        padding: '0 8px',
        height: '100%',
        fontSize: '0.75rem',
        color: 'var(--text-secondary)',
        position: 'relative',
        userSelect: 'none',
        cursor: 'pointer',
      }}
    >
      {/* eslint-disable-next-line no-restricted-syntax -- panel-type icon trigger is a 14px icon button embedded in a dockview tab header */}
      <button
        className="workspace-tab__switch"
        ref={buttonRef}
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          if (!menuOpen) updateMenuPosition();
          setMenuOpen((open) => !open);
        }}
        style={{
          background: 'none',
          border: 'none',
          cursor: 'pointer',
          padding: '2px',
          fontSize: '0.8rem',
          lineHeight: 1,
          color: 'var(--text-tertiary)',
          display: 'flex',
          alignItems: 'center',
        }}
        title={t('panel.switchType')}
        aria-label={`${t('panel.switchType')}: ${translatedTitle}`}
      >
        {Icon && <Icon size={14} />}
      </button>
      <span className="workspace-tab__mobile-icon" aria-hidden>
        {Icon && <Icon size={17} />}
      </span>
      <span
        className="workspace-tab__label"
        style={{
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
        }}
      >
        {translatedTitle}
        {dimensionLabel && (
          <span style={{ color: 'var(--text-tertiary)', marginLeft: '4px' }}>
            ({dimensionLabel})
          </span>
        )}
      </span>
      {menu}
    </div>
  );
};

// eslint-disable-next-line react-refresh/only-export-components
export const tabComponents: Record<string, React.FC<IDockviewPanelHeaderProps>> = {
  'workspace-tab': WorkspaceTab,
};
