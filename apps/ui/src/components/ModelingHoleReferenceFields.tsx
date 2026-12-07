import { Input } from './ui';
import { useI18n } from '../i18n';
import type { HoleReference } from '../services/modeling/contracts';

export function ModelingHoleReferenceFields({
  title,
  value,
  onChange,
}: {
  title: string;
  value: HoleReference;
  onChange: (value: HoleReference) => void;
}) {
  const { locale } = useI18n();
  const text = (zh: string, en: string) => (locale === 'en' ? en : zh);
  return (
    <fieldset className="modeling-feature-fields modeling-wide">
      <legend>{title}</legend>
      <p className="production-hint modeling-wide">
        {text(
          '用源码坐标中的孔段中点定位（mm）。只有范围内唯一匹配才会量测；请参考验收报告中的孔列表。',
          'Locate the bore midpoint in source coordinates (mm). Exactly one candidate must match. Use the detected-hole list in the report.'
        )}
      </p>
      <label>
        {text('孔轴向', 'Hole axis')}
        <select
          value={value.axis}
          onChange={(e) => onChange({ ...value, axis: e.target.value as HoleReference['axis'] })}
        >
          {['x', 'y', 'z'].map((a) => (
            <option key={a} value={a}>
              {a.toUpperCase()}
            </option>
          ))}
        </select>
      </label>
      <label>
        {text('搜索半径 mm', 'Search radius mm')}
        <Input
          type="number"
          step="any"
          min="0.000001"
          required
          value={value.searchRadius}
          onChange={(e) => onChange({ ...value, searchRadius: e.target.valueAsNumber })}
        />
      </label>
      {value.near.map((n, i) => (
        <label key={i}>
          {'XYZ'[i] + ' mm'}
          <Input
            type="number"
            step="any"
            required
            value={Number.isFinite(n) ? n : ''}
            onChange={(e) => {
              const near: HoleReference['near'] = [...value.near];
              near[i] = e.target.valueAsNumber;
              onChange({ ...value, near });
            }}
          />
        </label>
      ))}
    </fieldset>
  );
}
