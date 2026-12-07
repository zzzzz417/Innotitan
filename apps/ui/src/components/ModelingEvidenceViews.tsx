import type { ModelingView } from '../services/modeling/contracts';

const modelingViewLabels = {
  front: '正视 / Front',
  top: '俯视 / Top',
  right: '右视 / Right',
  iso: '等轴 / Isometric',
};

export function ModelingEvidenceViews({ views }: { views: ModelingView[] }) {
  return (
    <div className="modeling-views" data-testid="modeling-evidence-views">
      {views.map((view) => (
        <figure key={view.name}>
          <figcaption>{modelingViewLabels[view.name]}</figcaption>
          <svg viewBox="0 0 300 200" role="img" aria-label={modelingViewLabels[view.name]}>
            <path d={view.hiddenPath} className="modeling-hidden-edges" />
            <path d={view.visiblePath} className="modeling-visible-edges" />
          </svg>
          <small>{view.size.map((n) => n.toFixed(3)).join(' × ')} mm</small>
        </figure>
      ))}
    </div>
  );
}
