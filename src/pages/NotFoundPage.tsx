import { ButtonLink } from '../components/Button';
import { PageHeader } from '../components/PageHeader';
import { EmptyState } from '../components/States';

export function NotFoundPage() {
  return (
    <>
      <PageHeader title="Page not found" />
      <EmptyState title="Nothing lives at this address" action={<ButtonLink to="/">Go to Home</ButtonLink>}>
        The link may be mistyped, or the page may not exist yet.
      </EmptyState>
    </>
  );
}
