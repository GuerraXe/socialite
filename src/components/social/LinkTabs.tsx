import { Link } from 'react-router';

/**
 * Tabs that are real links (each view has its own address, so Back works and
 * views can be shared). The current one is marked with aria-current.
 */
export function LinkTabs({ label, tabs, current }: { label: string; tabs: { to: string; label: string; id: string }[]; current: string }) {
  return (
    <nav className="tabs" aria-label={label}>
      {tabs.map((t) => (
        <Link key={t.id} to={t.to} className="tabs__tab" aria-current={t.id === current ? 'page' : undefined} replace>
          {t.label}
        </Link>
      ))}
    </nav>
  );
}
