import { useEffect, useRef, type ReactNode } from 'react';
import { usePageTitle } from '../lib/usePageTitle';

/**
 * Page heading. Sets the tab title and, after in-app navigation, moves
 * keyboard/screen-reader focus to the heading so the new page is announced.
 */
export function PageHeader({ title, intro, children }: { title: string; intro?: ReactNode; children?: ReactNode }) {
  usePageTitle(title);
  const ref = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (document.body.dataset.navigated === 'true') ref.current?.focus();
  }, [title]);
  return (
    <header className="page-header">
      <h1 ref={ref} tabIndex={-1}>
        {title}
      </h1>
      {intro && <p className="page-header__intro">{intro}</p>}
      {children}
    </header>
  );
}
