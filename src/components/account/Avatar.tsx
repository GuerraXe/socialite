import { useAccount } from '../../lib/account/AccountProvider';

/** A member's picture, or their first letter on a tinted square when they have none. */
export function Avatar({
  path,
  name,
  size = 48,
  src,
}: {
  path: string | null;
  name: string;
  size?: number;
  /** A local preview URL that overrides path. */
  src?: string | null;
}) {
  const { api } = useAccount();
  const url = src ?? (path && api ? api.avatarUrl(path) : null);
  const style = { width: size, height: size, fontSize: Math.round(size * 0.42) };
  if (url) return <img className="avatar" src={url} alt="" width={size} height={size} style={style} />;
  return (
    <span className="avatar avatar--initial" style={style} aria-hidden="true">
      {(name.replace(/^@/, '')[0] ?? '?').toUpperCase()}
    </span>
  );
}
