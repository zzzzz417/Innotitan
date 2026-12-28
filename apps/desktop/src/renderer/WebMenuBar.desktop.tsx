// 标题栏里的菜单。macOS 有系统菜单栏，这里不画；Windows / Linux 按 shared/menu.ts 画一份。

import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useI18n } from '../../../ui/src/i18n';
import '../../../ui/src/components/WebMenuBar.css';
import { menuGroups, shortcutLabel, type MenuCommand } from '../shared/menu';
import { registerAppActions, runCommand } from './desktop/commands';
import { desktopBridge } from './desktop/kernel';

interface WebMenuBarProps {
  onExport: () => void;
  onSettings: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onShare?: () => void;
  hasMultipleFiles?: boolean;
}

/** 点菜单不抢焦点：撤销、复制要作用在原来的输入框上。 */
const keepFocus = (event: React.MouseEvent) => event.preventDefault();

export function WebMenuBar({ onExport, onSettings, onUndo, onRedo }: WebMenuBarProps) {
  const os = desktopBridge().window.os;
  useEffect(
    () => registerAppActions({ export: onExport, settings: onSettings, undo: onUndo, redo: onRedo }),
    [onExport, onSettings, onUndo, onRedo]
  );
  return os === 'darwin' ? null : <MenuBar />;
}

function MenuBar() {
  const os = desktopBridge().window.os;
  const { locale } = useI18n();
  const groups = useMemo(() => menuGroups(os, locale), [os, locale]);
  const [open, setOpen] = useState<number | null>(null);
  const [active, setActive] = useState(-1);
  const [left, setLeft] = useState({ x: 0, y: 0 });
  const bar = useRef<HTMLDivElement>(null);
  const dropdown = useRef<HTMLDivElement>(null);

  const show = (index: number | null) => {
    setOpen(index);
    setActive(-1);
    const rect = index === null ? null : bar.current?.children[index]?.getBoundingClientRect();
    if (rect) setLeft({ x: rect.left, y: rect.bottom });
  };

  const commands = open === null ? [] : groups[open]!.entries.filter((entry): entry is MenuCommand => entry !== 'separator');

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (open === null) {
        if (event.key !== 'F10' || event.shiftKey) return;
        show(0);
      } else if (event.key === 'Escape' || event.key === 'F10') show(null);
      else if (event.key === 'ArrowDown') setActive((active + 1) % commands.length);
      else if (event.key === 'ArrowUp') setActive((active <= 0 ? commands.length : active) - 1);
      else if (event.key === 'ArrowRight') show((open + 1) % groups.length);
      else if (event.key === 'ArrowLeft') show((open + groups.length - 1) % groups.length);
      else if (event.key === 'Enter' && commands[active]) {
        show(null);
        runCommand(commands[active].id);
      } else return;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    window.addEventListener('keydown', onKey, { capture: true });
    return () => window.removeEventListener('keydown', onKey, { capture: true });
  });

  useEffect(() => {
    if (open === null) return;
    const close = (event: Event) => {
      const target = event.target as Node | null;
      if (event.type === 'mousedown' && (bar.current?.contains(target) || dropdown.current?.contains(target))) return;
      show(null);
    };
    document.addEventListener('mousedown', close);
    // 标题栏空白处的点击归系统（拖动窗口），页面收不到，靠失去焦点来收起。
    window.addEventListener('blur', close);
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('mousedown', close);
      window.removeEventListener('blur', close);
      window.removeEventListener('resize', close);
    };
  }, [open]);

  return (
    <div className="web-menubar" role="menubar" onMouseDown={keepFocus}>
      <div className="web-menubar__menus" ref={bar}>
        {groups.map((group, index) => (
          <button
            key={group.id}
            type="button"
            role="menuitem"
            aria-haspopup="menu"
            aria-expanded={open === index}
            className={`web-menubar__trigger ${open === index ? 'web-menubar__trigger--active' : ''}`}
            onClick={() => show(open === index ? null : index)}
            onMouseEnter={() => open !== null && open !== index && show(index)}
          >
            {group.label}
          </button>
        ))}
      </div>
      {open !== null &&
        createPortal(
          <div
            ref={dropdown}
            role="menu"
            aria-label={groups[open]!.label}
            className="web-menubar__dropdown"
            style={{ left: left.x, top: left.y + 4 }}
            onMouseDown={keepFocus}
          >
            {groups[open]!.entries.map((entry, index) =>
              entry === 'separator' ? (
                <div key={`separator-${index}`} role="separator" className="web-menubar__separator" />
              ) : (
                <button
                  key={entry.id}
                  type="button"
                  role="menuitem"
                  className="web-menubar__item"
                  data-active={commands[active]?.id === entry.id}
                  onMouseEnter={() => setActive(commands.indexOf(entry))}
                  onClick={() => {
                    show(null);
                    runCommand(entry.id);
                  }}
                >
                  <span className="web-menubar__item-label">{entry.label}</span>
                  {entry.keys && (
                    <span className="web-menubar__item-shortcut">{shortcutLabel(entry.keys, os)}</span>
                  )}
                </button>
              )
            )}
          </div>,
          document.body
        )}
    </div>
  );
}
