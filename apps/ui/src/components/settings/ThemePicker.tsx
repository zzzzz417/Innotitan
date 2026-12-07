import { getTheme } from '../../themes';
import { Text } from '../ui';

interface ThemeSection {
  category: string;
  themes: Array<{ id: string; name: string }>;
}

interface ThemePickerProps {
  themes: ThemeSection[];
  value: string;
  onChange: (themeId: string) => void;
}

const SWATCH_KEYS = [
  (c: ReturnType<typeof getTheme>['colors']) => c.bg.primary,
  (c: ReturnType<typeof getTheme>['colors']) => c.bg.secondary,
  (c: ReturnType<typeof getTheme>['colors']) => c.accent.primary,
  (c: ReturnType<typeof getTheme>['colors']) => c.text.primary,
  (c: ReturnType<typeof getTheme>['colors']) => c.semantic.error,
  (c: ReturnType<typeof getTheme>['colors']) => c.semantic.success,
];

export function ThemePicker({ themes, value, onChange }: ThemePickerProps) {
  return (
    <div className="flex flex-col" style={{ gap: 'var(--space-field-gap)' }}>
      {themes.map((section) => (
        <div
          key={section.category}
          className="flex flex-col"
          style={{ gap: 'var(--space-label-gap)' }}
        >
          <Text variant="overline" color="tertiary">
            {section.category}
          </Text>
          {/* eslint-disable no-restricted-syntax -- swatch cards rely on the .theme-swatch CSS states (hover lift, selected ring); <Button> doesn't support them */}
          <div className="grid grid-cols-2 sm:grid-cols-3" style={{ gap: 'var(--space-2)' }}>
            {section.themes.map((entry) => {
              const themeData = getTheme(entry.id);
              const isSelected = value === entry.id;
              return (
                <button
                  key={entry.id}
                  type="button"
                  onClick={() => onChange(entry.id)}
                  className="theme-swatch"
                  data-selected={isSelected}
                  aria-pressed={isSelected}
                >
                  <span className="flex h-5 rounded overflow-hidden w-full">
                    {SWATCH_KEYS.map((pick, i) => (
                      <span
                        key={i}
                        className="flex-1"
                        style={{ background: pick(themeData.colors) }}
                      />
                    ))}
                  </span>
                  <span
                    className="text-xs truncate w-full"
                    style={{
                      color: isSelected ? 'var(--text-primary)' : 'var(--text-secondary)',
                      fontWeight: isSelected ? 600 : 400,
                    }}
                  >
                    {entry.name}
                  </span>
                </button>
              );
            })}
          </div>
          {/* eslint-enable no-restricted-syntax */}
        </div>
      ))}
    </div>
  );
}
