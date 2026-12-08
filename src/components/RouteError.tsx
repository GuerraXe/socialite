import { isRouteErrorResponse, useRouteError } from 'react-router';
import { ButtonLink } from './Button';
import { ErrorState } from './States';
import { PageHeader } from './PageHeader';

/** Shown when a page crashes while rendering, instead of a blank screen. */
export function RouteError() {
  const error = useRouteError();
  const detail = isRouteErrorResponse(error)
    ? `${error.status} ${error.statusText}`
    : error instanceof Error
      ? error.message
      : 'Unknown error';
  return (
    <div className="shell__main">
      <PageHeader title="Something broke" />
      <ErrorState title="This page hit an error">
        Reloading usually fixes it. Details: {detail}
      </ErrorState>
      <ButtonLink to="/">Back to Home</ButtonLink>
    </div>
  );
}
