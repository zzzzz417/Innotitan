import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { eventBus } from '../platform';
import { t } from '../i18n';
import './WebMenuBar.css';

type MenuActionItem = { type: 'action'; id: string; label: string; shortcut?: string };
type MenuSeparator = { type: 'separator' };
type MenuItemDef = MenuActionItem | MenuSeparator;
type MenuDef = { label: string; items: MenuItemDef[] };

function modKey(): string {
  const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
  return isMac ? '\u2318' : 'Ctrl';
}

function getMenuBarDef(mod: string): MenuDef[] {
  return [
    {
      label: t('menu.file'),
      items: [
        { type: 'action', id: 'file.save', label: t('menu.save'), shortcut: `${mod}+S` },
        { type: 'action', id: 'file.saveAs', label: t('menu.saveAs'), shortcut: `${mod}+\u21E7+S` },
        {
          type: 'action',
          id: 'file.saveAll',
          label: t('menu.saveAll'),
          shortcut: `${mod}+\u2325+S`,
        },
        { type: 'separator' },
        { type: 'action', id: 'file.export', label: `${t('menu.export')}...` },
        { type: 'separator' },
        { type: 'action', id: 'file.settings', label: t('menu.settings'), shortcut: `${mod}+,` },
      ],
    },
    {
      label: t('menu.edit'),
      items: [
        { type: 'action', id: 'edit.undo', label: t('menu.undo'), shortcut: `${mod}+Z` },
        { type: 'action', id: 'edit.redo', label: t('menu.redo'), shortcut: `${mod}+\u21E7+Z` },
        { type: 'separator' },
        { type: 'action', id: 'edit.find', label: t('menu.find'), shortcut: `${mod}+F` },
        {
          type: 'action',
          id: 'edit.replace',
          label: t('menu.replace'),
          shortcut: `${mod}+\u2325+F`,
        },
        { type: 'separator' },
        { type: 'action', id: 'edit.render', label: t('menu.render'), shortcut: `${mod}+\u23CE` },
      ],
    },
  ];
}

function MenuDropdown({
  items,
  onAction,
  onClose,
  dropdownRef,
  position,
}: {
  items: MenuItemDef[];
  onAction: (id: string) => void;
  onClose: () => void;
  dropdownRef: React.RefObject<HTMLDivElement>;
  position: { left: number; top: number };
}) {
  return (
    <div
      ref={dropdownRef}
      className="web-menubar__dropdown"
      style={{ left: position.left, top: position.top }}
    >
      {items.map((item, idx) => {
        if (item.type === 'separator') {
          return (
            <div
              key={`sep-${item.type}-after-${idx > 0 ? (items[idx - 1] as MenuActionItem).id : 'start'}`}
              className="web-menubar__separator"
            />
          );
        }
        return (
          // eslint-disable-next-line no-restricted-syntax -- WebMenuBar uses CSS-class-based styling (web-menubar__item) defined in its own stylesheet; migrating to <Button> would break those styles
          <button
            key={item.id}
            type="button"
            className="web-menubar__item"
            onClick={() => {
              onAction(item.id);
              onClose();
            }}
          >
            <span className="web-menubar__item-label">{item.label}</span>
            {item.shortcut && <span className="web-menubar__item-shortcut">{item.shortcut}</span>}
          </button>
        );
      })}
    </div>
  );
}

interface WebMenuBarProps {
  onExport: () => void;
  onShare?: () => void;
  onSettings: () => void;
  onUndo: () => void;
  onRedo: () => void;
  hasMultipleFiles?: boolean;
}

export function WebMenuBar({ onExport, onShare, onSettings, onUndo, onRedo }: WebMenuBarProps) {
  const [openMenu, setOpenMenu] = useState<number | null>(null);
  const [dropdownPosition, setDropdownPosition] = useState({ left: 0, top: 0 });
  const barRef = useRef<HTMLDivElement>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const triggerRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const menuDef = useMemo(() => {
    const nextMenuDef = getMenuBarDef(modKey());
    // Single-file models also carry specifications and review evidence.
    {
      const fileMenu = nextMenuDef[0]?.items;
      if (fileMenu) {
        const saveAllIdx = fileMenu.findIndex(
          (item) => item.type === 'action' && item.id === 'file.saveAll'
        );
        if (saveAllIdx >= 0) {
          fileMenu.splice(
            saveAllIdx + 1,
            0,
            {
              type: 'action',
              id: 'file.saveProject',
              label: t('menu.saveProjectZip'),
            },
            { type: 'action', id: 'file.openProject', label: t('menu.openProjectZip') }
          );
        }
      }
    }
    if (onShare) {
      const exportIdx = nextMenuDef[0]?.items.findIndex(
        (item) => item.type === 'action' && item.id === 'file.export'
      );
      if (exportIdx !== undefined && exportIdx >= 0) {
        nextMenuDef[0]?.items.splice(exportIdx + 1, 0, {
          type: 'action',
          id: 'file.share',
          label: t('menu.share'),
        });
      }
    }
    return nextMenuDef;
  }, [onShare]);

  const handleClose = useCallback(() => {
    setOpenMenu(null);
  }, []);

  const handleAction = useCallback(
    (id: string) => {
      switch (id) {
        case 'file.save':
          eventBus.emit('menu:file:save');
          break;
        case 'file.saveAs':
          eventBus.emit('menu:file:save_as');
          break;
        case 'file.saveAll':
          eventBus.emit('menu:file:save_all');
          break;
        case 'file.export':
          onExport();
          break;
        case 'file.openProject':
          eventBus.emit('menu:file:open_project');
          break;
        case 'file.saveProject':
          eventBus.emit('menu:file:save_project');
          break;
        case 'file.share':
          onShare?.();
          break;
        case 'file.settings':
          onSettings();
          break;
        case 'edit.undo':
          onUndo();
          break;
        case 'edit.redo':
          onRedo();
          break;
        case 'edit.find':
          eventBus.emit('menu:edit:find');
          break;
        case 'edit.replace':
          eventBus.emit('menu:edit:replace');
          break;
        case 'edit.render':
          eventBus.emit('render-requested', {});
          break;
      }
    },
    [onExport, onRedo, onSettings, onShare, onUndo]
  );

  useEffect(() => {
    if (openMenu === null) return;

    const onClickOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        barRef.current &&
        !barRef.current.contains(target) &&
        !dropdownRef.current?.contains(target)
      ) {
        setOpenMenu(null);
      }
    };
    const onEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenMenu(null);
    };

    document.addEventListener('mousedown', onClickOutside);
    document.addEventListener('keydown', onEscape);
    return () => {
      document.removeEventListener('mousedown', onClickOutside);
      document.removeEventListener('keydown', onEscape);
    };
  }, [openMenu]);

  useLayoutEffect(() => {
    if (openMenu === null) return;

    const updateDropdownPosition = () => {
      const trigger = triggerRefs.current[openMenu];
      if (!trigger) return;

      const rect = trigger.getBoundingClientRect();
      setDropdownPosition({
        left: rect.left,
        top: rect.bottom + 4,
      });
    };

    updateDropdownPosition();
    window.addEventListener('resize', updateDropdownPosition);
    window.addEventListener('scroll', updateDropdownPosition, true);
    return () => {
      window.removeEventListener('resize', updateDropdownPosition);
      window.removeEventListener('scroll', updateDropdownPosition, true);
    };
  }, [openMenu]);

  return (
    <div className="web-menubar" ref={barRef}>
      <div className="web-menubar__menus">
        {menuDef.map((menu, i) => (
          <div key={menu.label} className="web-menubar__menu-wrapper">
            {/* eslint-disable-next-line no-restricted-syntax -- web-menubar__trigger is a CSS-class-based menu trigger with active class toggling; migrating to <Button> would conflict with the menubar stylesheet */}
            <button
              ref={(element) => {
                triggerRefs.current[i] = element;
              }}
              type="button"
              className={`web-menubar__trigger ${openMenu === i ? 'web-menubar__trigger--active' : ''}`}
              onClick={() => setOpenMenu(openMenu === i ? null : i)}
              onMouseEnter={() => {
                if (openMenu !== null) setOpenMenu(i);
              }}
            >
              {menu.label}
            </button>
          </div>
        ))}
      </div>
      {openMenu !== null &&
        createPortal(
          <MenuDropdown
            items={menuDef[openMenu].items}
            onAction={handleAction}
            onClose={handleClose}
            dropdownRef={dropdownRef}
            position={dropdownPosition}
          />,
          document.body
        )}
    </div>
  );
}
