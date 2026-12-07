import logoUrl from '../assets/logo.png';
import whiteLogoUrl from '../assets/logo-white.png';
import { useTheme } from '../contexts/ThemeContext';
import { isLightTheme } from '../themes';

interface BrandLogoProps {
  compact?: boolean;
}

export function BrandLogo({ compact = false }: BrandLogoProps) {
  const { theme } = useTheme();
  const isWeb =
    typeof document !== 'undefined' && document.documentElement.dataset.platform === 'web';

  if (isWeb) {
    return (
      <span
        role="img"
        aria-label="INNOTITAN"
        className={`brand-logo-web relative block ${
          compact ? 'w-36 max-w-[36vw]' : 'w-56 max-w-[44vw]'
        } select-none`}
      >
        <img
          src="/innotitan-wordmark.png"
          alt=""
          className="block h-auto w-full"
          draggable={false}
        />
        {!isLightTheme(theme) && (
          <img
            src="/innotitan-wordmark.png"
            alt=""
            aria-hidden="true"
            className="absolute inset-0 block h-auto w-full"
            style={{ clipPath: 'inset(0 0 0 21%)', filter: 'invert(1)' }}
            draggable={false}
          />
        )}
      </span>
    );
  }

  return (
    <img
      src={isLightTheme(theme) ? logoUrl : whiteLogoUrl}
      alt="InnoCAD Studio"
      className={
        compact ? 'h-auto w-36 max-w-[36vw] select-none' : 'h-auto w-56 max-w-[44vw] select-none'
      }
      draggable={false}
    />
  );
}
