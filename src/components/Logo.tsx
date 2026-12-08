import { Link } from 'react-router';

/**
 * The SociaLite mark: two people, one in front of the other, white on the
 * brand pink. The thin pink outline on the front person makes the gap that
 * separates them. public/favicon.svg is the same drawing.
 */
export function LogoMark({ size = 32 }: { size?: number }) {
  return (
    <svg className="logo__mark" width={size} height={size} viewBox="0 0 32 32" aria-hidden="true" focusable="false">
      <rect className="logo__mark-bg" width="32" height="32" rx="6" />
      <circle cx="21.9" cy="11.9" r="3.5" fill="#fff" />
      <path d="M16.4 22.6C16.4 18.6 19 16.1 22.5 16.1S28.7 18.6 28.7 22.6Z" fill="#fff" />
      <circle className="logo__mark-gap" cx="11.6" cy="11.4" r="4.3" fill="#fff" strokeWidth="1.1" />
      <path
        className="logo__mark-gap"
        d="M3.2 24.6C3.2 19.6 6.9 16.4 11.6 16.4S20 19.6 20 24.6Z"
        fill="#fff"
        strokeWidth="1.3"
        strokeLinejoin="round"
      />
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
