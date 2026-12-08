import { fullTime, shortTime } from '../../lib/social/format';

/** A short time ("5m", "3 Dec") with the full date for hover and screen readers. */
export function TimeStamp({ iso, className }: { iso: string; className?: string }) {
  const full = fullTime(iso);
  return (
    <time dateTime={iso} title={full} className={className}>
      <span aria-hidden="true">{shortTime(iso)}</span>
      <span className="visually-hidden">{full}</span>
    </time>
  );
}
