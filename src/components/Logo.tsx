import { Link } from 'react-router';

/**
 * Placeholder mark (pink square, two figures) drawn after the owner's logo.
 * Swap for brand/logo.png once the real file is in the repo.
 */
export function LogoMark({ size = 32 }: { size?: number }) {
  return (
    <svg className="logo__mark" width={size} height={size} viewBox="0 0 32 32" aria-hidden="true" focusable="false">
      <rect className="logo__mark-bg" width="32" height="32" rx="6" />
      <circle cx="12" cy="11" r="3.2" fill="#fff" />
      <circle cx="21" cy="11" r="3.2" fill="#fff" />
      <path d="M6.5 25c0-4.5 2.5-7.5 5.5-7.5s5.5 3 5.5 7.5zM15.5 25c0-4.5 2.5-7.5 5.5-7.5s5.5 3 5.5 7.5z" fill="#fff" />
    </svg>
  );
}

export function Logo({ size = 32 }: { size?: number }) {
  return (
    <Link to="/" className="logo" aria-label="SociaLite home">
      <LogoMark size={size} />
      <span className="logo__word" aria-hidden="true">
        Socia<span>Lite</span>
      </span>
    </Link>
  );
}
