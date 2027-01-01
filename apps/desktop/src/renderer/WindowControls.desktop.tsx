import { useEffect, useState } from 'react';
import { desktopBridge } from './desktop/kernel';
import type { WindowInfo } from '../shared/bridge';

export function WindowControls() {
  const win = desktopBridge().window;
  const [info, setInfo] = useState<WindowInfo>({ fullscreen: false, maximized: false, zoom: 1 });

  useEffect(() => {
    return win.onInfo(setInfo);
  }, [win]);

  if ((win.os !== 'win32' && win.os !== 'linux') || info.fullscreen) {
    return null;
  }

  const maximizeLabel = info.maximized ? '向下还原' : '最大化';

  return (
    <div className="window-controls" data-testid="window-controls">
      <button
        type="button"
        className="window-controls__button"
        aria-label="最小化"
        title="最小化"
        data-testid="window-minimize"
        onClick={() => win.minimize()}
      >
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
          <path d="M0 5h10" stroke="currentColor" strokeWidth="1" fill="none" />
        </svg>
      </button>
      <button
        type="button"
        className="window-controls__button"
        aria-label={maximizeLabel}
        title={maximizeLabel}
        data-testid="window-maximize"
        onClick={() => win.toggleMaximize()}
      >
        {info.maximized ? (
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
            <path
              d="M2.5 2.5V0.5h7v7h-2M0.5 2.5h7v7h-7z"
              stroke="currentColor"
              strokeWidth="1"
              fill="none"
            />
          </svg>
        ) : (
          <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
            <rect
              x="0.5"
              y="0.5"
              width="9"
              height="9"
              stroke="currentColor"
              strokeWidth="1"
              fill="none"
            />
          </svg>
        )}
      </button>
      <button
        type="button"
        className="window-controls__button window-controls__button--close"
        aria-label="关闭"
        title="关闭"
        data-testid="window-close"
        onClick={() => win.close()}
      >
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
          <path d="M1 1l8 8M9 1L1 9" stroke="currentColor" strokeWidth="1" fill="none" />
        </svg>
      </button>
    </div>
  );
}
