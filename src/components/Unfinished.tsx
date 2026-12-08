import { ROADMAP, type RoadmapFeature } from '../lib/roadmap';
import { Icon } from './Icon';

/**
 * Says plainly that a feature isn't built yet, and which stage builds it.
 * Use this instead of anything that pretends to work.
 */
export function UnfinishedNotice({ feature, children }: { feature: RoadmapFeature; children?: React.ReactNode }) {
  const { stage, label } = ROADMAP[feature];
  return (
    <div className="notice" role="note" data-unfinished={feature}>
      <Icon name="construction" />
      <div>
        <p className="notice__title">
          Not built yet: {label} (Stage {stage})
        </p>
        <p>{children ?? 'This part of SociaLite is still under construction. Nothing here works yet.'}</p>
      </div>
    </div>
  );
}

export function UnfinishedBadge({ feature }: { feature: RoadmapFeature }) {
  return <span className="badge badge--notice">Stage {ROADMAP[feature].stage}</span>;
}
