import { useId, type ReactNode } from 'react';

/** A boxed section with an optional title bar, like an old forum panel. */
export function Panel({ title, flush, children }: { title?: string; flush?: boolean; children: ReactNode }) {
  const id = useId();
  return (
    <section className="panel" aria-labelledby={title ? id : undefined}>
      {title && (
        <h2 className="panel__title" id={id}>
          {title}
        </h2>
      )}
      <div className={flush ? 'panel__body panel__body--flush' : 'panel__body'}>{children}</div>
    </section>
  );
}
