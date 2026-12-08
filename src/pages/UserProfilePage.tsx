import { useParams } from 'react-router';
import { normalizeUsername, usernameFormatError } from '../../supabase/functions/_shared/rules.ts';
import { ButtonLink } from '../components/Button';
import { PageHeader } from '../components/PageHeader';
import { ErrorState } from '../components/States';
import { ProfileView } from './profile/ProfileView';

/** Same rule the database enforces (supabase/functions/_shared/rules.ts). */
export const USERNAME_PATTERN = /^[a-z0-9_]{3,20}$/;

/** Anyone's public profile at #/u/<username>. Works without an account. */
export function UserProfilePage() {
  const { username: raw = '' } = useParams();
  const username = normalizeUsername(raw);
  const valid = !usernameFormatError(username);

  return (
    <>
      <PageHeader title={valid ? `@${username}` : 'Profile'} />
      {valid ? (
        <ProfileView username={username} />
      ) : (
        <>
          <ErrorState title="That isn't a valid username">
            Usernames are 3–20 characters: lowercase letters, numbers and underscores.
          </ErrorState>
          <ButtonLink to="/">Back to Home</ButtonLink>
        </>
      )}
    </>
  );
}
