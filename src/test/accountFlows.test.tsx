/**
 * The account journeys as a person would click through them, against an
 * in-memory fake of Supabase (src/test/fakeAccountApi.ts). Several renders can
 * share one FakeBackend to act as different devices.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { vi } from 'vitest';
import { DeviceVault, memoryStore } from '../lib/identity/deviceVault';
import { buildRecoveryFile, generateRecoveryPhrase } from '../lib/identity/recovery';
import { UNKNOWN_KEY_MESSAGE } from '../pages/account/RestoreFlow';
import { createFakeApi, FakeBackend } from './fakeAccountApi';
import { renderApp } from './helpers';

beforeEach(() => {
  vi.spyOn(window, 'confirm').mockReturnValue(true);
  URL.createObjectURL = vi.fn(() => 'blob:test');
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => vi.restoreAllMocks());

/** Reads the 24 words off the recovery screen. */
function phraseOnScreen(): string {
  const list = screen.getByRole('list', { name: 'Your 24-word recovery key' });
  return within(list)
    .getAllByRole('listitem')
    .map((li) => li.querySelector('.recovery__word')!.textContent)
    .join(' ');
}

async function signUp(
  user: ReturnType<typeof userEvent.setup>,
  fields: { username: string; displayName?: string; bio?: string },
) {
  await user.type(await screen.findByRole('textbox', { name: 'Username' }), fields.username);
  if (fields.displayName) await user.type(screen.getByRole('textbox', { name: 'Display name (optional)' }), fields.displayName);
  if (fields.bio) await user.type(screen.getByRole('textbox', { name: 'Bio (optional)' }), fields.bio);
  await screen.findByText(/is available|taken|reserved|similar|on hold/);
  await user.click(screen.getByRole('button', { name: 'Create Account' }));
}

async function finishRecovery(user: ReturnType<typeof userEvent.setup>, opts: { keepCopy?: boolean } = {}) {
  await screen.findByRole('list', { name: 'Your 24-word recovery key' });
  const phrase = phraseOnScreen();
  const continueButton = screen.getByRole('button', { name: 'Continue to SociaLite' });
  expect(continueButton).toBeDisabled();
  await user.click(screen.getByRole('checkbox', { name: /I have saved my recovery key/ }));
  if (opts.keepCopy) await user.click(screen.getByRole('checkbox', { name: /keep an encrypted copy/i }));
  await user.click(continueButton);
  await screen.findByRole('heading', { level: 1, name: 'Profile' });
  return phrase;
}

describe('signing up', () => {
  it('needs only a username, then shows the recovery key and signs you in', async () => {
    const user = userEvent.setup();
    const api = createFakeApi();
    const { router, vault } = renderApp('/account', { api });

    await signUp(user, { username: 'NewPerson', displayName: 'New Person', bio: 'Hello!' });
    expect(await screen.findByText(/Welcome, @newperson!/)).toBeInTheDocument();
    expect(screen.getByText(/Nobody can reset them for you/)).toBeInTheDocument();
    const phrase = await finishRecovery(user);

    expect(phrase.split(' ')).toHaveLength(24);
    expect(router.state.location.pathname).toBe('/profile');
    // The profile page loads the public profile from the server.
    await waitFor(() => expect(screen.getByText('New Person')).toBeInTheDocument());
    expect(screen.getAllByText('@newperson').length).toBeGreaterThan(0);
    expect(screen.getByText('Hello!')).toBeInTheDocument();

    const account = [...api.backend.accounts.values()][0];
    expect(account).toMatchObject({ username: 'newperson', display_name: 'New Person', bio: 'Hello!' });
    expect(account.recovery_confirmed_at).not.toBeNull();
    // Off by default: nothing about the key is kept on the device.
    expect(await vault.has(account.id)).toBe(false);
  });

  it('works with every optional field left empty', async () => {
    const user = userEvent.setup();
    const api = createFakeApi();
    renderApp('/account', { api });
    await signUp(user, { username: 'minimal_me' });
    await finishRecovery(user);
    expect([...api.backend.accounts.values()][0]).toMatchObject({ username: 'minimal_me', display_name: null, bio: null });
  });

  it('can keep an encrypted copy on the device when asked, and show it again in Settings', async () => {
    const user = userEvent.setup();
    const api = createFakeApi();
    const vault = new DeviceVault(memoryStore());
    renderApp('/account', { api, vault });
    await signUp(user, { username: 'keeper' });
    const phrase = await finishRecovery(user, { keepCopy: true });
    const id = api.sessionUserId()!;
    expect(await vault.load(id)).toBe(phrase);

    await user.click(screen.getByRole('link', { name: 'Edit profile' }));
    await user.click(await screen.findByRole('button', { name: 'Show recovery key' }));
    expect(phraseOnScreen()).toBe(phrase);
    await user.click(screen.getByRole('button', { name: 'Download recovery file' }));
    expect(URL.createObjectURL).toHaveBeenCalled();
  });

  it('warns before leaving the recovery screen without confirming', async () => {
    const user = userEvent.setup();
    vi.mocked(window.confirm).mockReturnValue(false);
    const { router } = renderApp('/account', { api: createFakeApi() });
    await signUp(user, { username: 'leaver' });
    await screen.findByRole('list', { name: 'Your 24-word recovery key' });
    await user.click(screen.getAllByRole('link', { name: 'Home' })[0]);
    expect(window.confirm).toHaveBeenCalledWith(expect.stringMatching(/haven't confirmed saving your recovery key/));
    expect(router.state.location.pathname).toBe('/account');
  });

  it('says when a username is taken, ignoring capital letters, and creates nothing', async () => {
    const user = userEvent.setup();
    const backend = new FakeBackend();
    backend.seedMember(generateRecoveryPhrase(), 'alice');
    renderApp('/account', { api: createFakeApi(backend) });

    await signUp(user, { username: 'ALICE' });
    expect(await screen.findByText('That username is taken.')).toBeInTheDocument();
    expect(backend.userCount()).toBe(1);
    expect(screen.queryByRole('list', { name: 'Your 24-word recovery key' })).not.toBeInTheDocument();
  });

  it('flags reserved and badly formed names as you type', async () => {
    const user = userEvent.setup();
    renderApp('/account', { api: createFakeApi() });
    const box = await screen.findByRole('textbox', { name: 'Username' });
    await user.type(box, 'support');
    expect(await screen.findByText(/That name is reserved/)).toBeInTheDocument();
    await user.clear(box);
    await user.type(box, 'bad name');
    expect(await screen.findByText(/Only lowercase letters, numbers and underscores/)).toBeInTheDocument();
  });

  it('lets you pick another name if someone grabs yours mid-sign-up, reusing the same sign-in', async () => {
    const user = userEvent.setup();
    const api = createFakeApi();
    renderApp('/account', { api });
    api.failNextCreate('username_taken');
    await signUp(user, { username: 'racer' });
    expect(await screen.findByText('That username is taken.')).toBeInTheDocument();

    const box = screen.getByRole('textbox', { name: 'Username' });
    await user.clear(box);
    await user.type(box, 'racer_two');
    await screen.findByText('@racer_two is available.');
    await user.click(screen.getByRole('button', { name: 'Create Account' }));
    await finishRecovery(user);
    expect(api.backend.userCount()).toBe(1); // no second, orphaned sign-in
    expect(api.backend.calls.filter((c) => c === 'signIn')).toHaveLength(1);
  });
});

describe('restoring an account on another device', () => {
  async function createdOnDeviceA() {
    const user = userEvent.setup();
    const backend = new FakeBackend();
    const deviceA = renderApp('/account', { api: createFakeApi(backend) });
    await signUp(user, { username: 'traveller', displayName: 'Trav' });
    const phrase = await finishRecovery(user);
    deviceA.unmount();
    return { backend, phrase };
  }

  it('signs in to the same account by typing the 24 words', async () => {
    const { backend, phrase } = await createdOnDeviceA();
    const user = userEvent.setup();
    const deviceB = createFakeApi(backend);
    const { router } = renderApp('/account', { api: deviceB });

    await user.click(await screen.findByRole('tab', { name: 'Restore account' }));
    await user.click(screen.getByRole('textbox', { name: 'Recovery key' }));
    await user.paste(phrase.toUpperCase().split(' ').map((w, i) => `${i + 1}. ${w}`).join('\n'));
    await user.click(screen.getByRole('button', { name: 'Restore account' }));

    await screen.findByRole('heading', { level: 1, name: 'Profile' });
    expect(router.state.location.pathname).toBe('/profile');
    await waitFor(() => expect(screen.getByText('Trav')).toBeInTheDocument());
    expect(deviceB.sessionUserId()).toBe([...backend.accounts.values()][0].id);
    expect(backend.userCount()).toBe(1);
  });

  it('signs in by opening the recovery file', async () => {
    const { backend, phrase } = await createdOnDeviceA();
    const user = userEvent.setup();
    renderApp('/account', { api: createFakeApi(backend) });
    await user.click(await screen.findByRole('tab', { name: 'Restore account' }));
    const file = new File([buildRecoveryFile(phrase, 'traveller')], 'socialite-recovery-traveller.txt', { type: 'text/plain' });
    await user.upload(screen.getByLabelText('Open recovery file…'), file);
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Recovery key' })).toHaveValue(buildRecoveryFile(phrase, 'traveller')));
    await user.click(screen.getByRole('button', { name: 'Restore account' }));
    await waitFor(() => expect(screen.getByText('Trav')).toBeInTheDocument());
  });

  it('explains a mistyped key without contacting the server', async () => {
    const user = userEvent.setup();
    const api = createFakeApi();
    renderApp('/account', { api });
    await user.click(await screen.findByRole('tab', { name: 'Restore account' }));
    await user.type(screen.getByRole('textbox', { name: 'Recovery key' }), 'apple banana cherry');
    await user.click(screen.getByRole('button', { name: 'Restore account' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('A recovery key has 24 words. This has 3.');
    expect(api.backend.calls).not.toContain('signIn');
  });

  it('says so when a valid key has no account, and leaves nothing behind', async () => {
    const user = userEvent.setup();
    const api = createFakeApi();
    renderApp('/account', { api });
    await user.click(await screen.findByRole('tab', { name: 'Restore account' }));
    await user.click(screen.getByRole('textbox', { name: 'Recovery key' }));
    await user.paste(generateRecoveryPhrase());
    await user.click(screen.getByRole('button', { name: 'Restore account' }));
    expect(await screen.findByText(UNKNOWN_KEY_MESSAGE)).toBeInTheDocument();
    expect(api.sessionUserId()).toBeNull();
    expect(api.backend.userCount()).toBe(0); // the empty sign-in was removed
  });

  it("can't be used to take over an account by claiming its username", async () => {
    const backend = new FakeBackend();
    const victim = backend.seedMember(generateRecoveryPhrase(), 'victim');
    const user = userEvent.setup();
    const attacker = createFakeApi(backend);
    renderApp('/account', { api: attacker });
    await user.click(await screen.findByRole('tab', { name: 'Restore account' }));
    await user.click(screen.getByRole('textbox', { name: 'Recovery key' }));
    await user.paste(generateRecoveryPhrase()); // anything but the victim's key
    await user.click(screen.getByRole('button', { name: 'Restore account' }));
    await screen.findByText(UNKNOWN_KEY_MESSAGE);
    expect(attacker.sessionUserId()).not.toBe(victim.id);
  });
});

describe('signing out', () => {
  it('signs out this device after a warning, erases the device copy, and the key still works afterwards', async () => {
    const user = userEvent.setup();
    const backend = new FakeBackend();
    const phrase = generateRecoveryPhrase();
    const account = backend.seedMember(phrase, 'leaving');
    const api = createFakeApi(backend, account.id);
    const vault = new DeviceVault(memoryStore());
    await vault.save(account.id, phrase);
    renderApp('/settings', { api, vault });

    await user.click(await screen.findByRole('button', { name: 'Sign out of this device' }));
    expect(window.confirm).toHaveBeenCalledWith(expect.stringMatching(/recovery key/));
    expect(await screen.findByText('You are signed out of this device.')).toBeInTheDocument();
    expect(api.sessionUserId()).toBeNull();
    expect(await vault.has(account.id)).toBe(false);
    expect(backend.accounts.has(account.id)).toBe(true); // the account itself is untouched

    await user.click(screen.getByRole('tab', { name: 'Restore account' }));
    await user.click(screen.getByRole('textbox', { name: 'Recovery key' }));
    await user.paste(phrase);
    await user.click(screen.getByRole('button', { name: 'Restore account' }));
    await screen.findByRole('heading', { level: 1, name: 'Profile' });
    expect(api.sessionUserId()).toBe(account.id);
  });

  it('stays signed in if the warning is cancelled', async () => {
    const user = userEvent.setup();
    vi.mocked(window.confirm).mockReturnValue(false);
    const backend = new FakeBackend();
    const account = backend.seedMember(generateRecoveryPhrase(), 'stayer');
    const api = createFakeApi(backend, account.id);
    renderApp('/settings', { api });
    await user.click(await screen.findByRole('button', { name: 'Sign out of this device' }));
    expect(api.sessionUserId()).toBe(account.id);
  });

  it('remembers the identity: a returning visit is signed in without asking for anything', async () => {
    const backend = new FakeBackend();
    const account = backend.seedMember(generateRecoveryPhrase(), 'regular');
    renderApp('/', { api: createFakeApi(backend, account.id) });
    expect(await screen.findByText('@regular')).toBeInTheDocument();
    expect(screen.getByText('Signed in as')).toBeInTheDocument();
  });
});

describe('deleting an account', () => {
  it('requires typing the username, then removes everything and holds the name', async () => {
    const user = userEvent.setup();
    const backend = new FakeBackend();
    const phrase = generateRecoveryPhrase();
    const account = backend.seedMember(phrase, 'goodbye');
    const api = createFakeApi(backend, account.id);
    const { router } = renderApp('/settings', { api });

    const button = await screen.findByRole('button', { name: 'Delete my account forever' });
    const box = screen.getByRole('textbox', { name: /Type your username/ });
    await user.type(box, 'goodby');
    expect(button).toBeDisabled();
    await user.type(box, 'e');
    await user.click(button);

    expect(await screen.findByText('Your account has been deleted.')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/account');
    expect(backend.accounts.size).toBe(0);
    expect(backend.userCount()).toBe(0);
    expect(backend.status('goodbye', null)).toBe('held');
  });

  it('makes the old recovery key useless', async () => {
    const user = userEvent.setup();
    const backend = new FakeBackend();
    const phrase = generateRecoveryPhrase();
    const account = backend.seedMember(phrase, 'erased');
    await createFakeApi(backend, account.id).deleteAccount('erased');
    renderApp('/account', { api: createFakeApi(backend) });
    await user.click(await screen.findByRole('tab', { name: 'Restore account' }));
    await user.click(screen.getByRole('textbox', { name: 'Recovery key' }));
    await user.paste(phrase);
    await user.click(screen.getByRole('button', { name: 'Restore account' }));
    expect(await screen.findByText(UNKNOWN_KEY_MESSAGE)).toBeInTheDocument();
  });
});

describe('account settings', () => {
  function member(extra = {}) {
    const backend = new FakeBackend();
    const account = backend.seedMember(generateRecoveryPhrase(), 'settler', { display_name: 'Old', bio: 'Old bio', ...extra });
    return { backend, account, api: createFakeApi(backend, account.id) };
  }

  it('changes display name and bio', async () => {
    const user = userEvent.setup();
    const { api, account } = member();
    renderApp('/settings', { api });
    const name = await screen.findByRole('textbox', { name: /^Display name/ });
    await user.clear(name);
    await user.type(name, 'New Name');
    const bio = screen.getByRole('textbox', { name: 'Bio' });
    await user.clear(bio);
    await user.type(bio, 'New bio');
    await user.click(screen.getByRole('button', { name: 'Save profile' }));
    expect(await screen.findByText('Profile saved.')).toBeInTheDocument();
    expect(api.backend.accounts.get(account.id)).toMatchObject({ display_name: 'New Name', bio: 'New bio' });
    expect(screen.getAllByText('@settler').length).toBeGreaterThan(0); // sidebar
  });

  it('refuses hidden characters in the display name before saving', async () => {
    const user = userEvent.setup();
    const { api } = member();
    renderApp('/settings', { api });
    const name = await screen.findByRole('textbox', { name: /^Display name/ });
    await user.clear(name);
    await user.click(name);
    await user.paste('Ali​ce');
    await user.click(screen.getByRole('button', { name: 'Save profile' }));
    expect(await screen.findByText(/hidden or control characters/)).toBeInTheDocument();
    expect(api.backend.calls).not.toContain('updateProfile');
  });

  it('changes the username once, then shows when it can change again', async () => {
    const user = userEvent.setup();
    const { api, backend } = member();
    renderApp('/settings', { api });
    await user.type(await screen.findByRole('textbox', { name: 'New username' }), 'renamed');
    await screen.findByText('@renamed is available.');
    await user.click(screen.getByRole('button', { name: 'Change username' }));
    expect(window.confirm).toHaveBeenCalledWith(expect.stringMatching(/once .*30 days|again for 30 days/));
    expect(await screen.findByText('Your username is now @renamed.')).toBeInTheDocument();
    expect(screen.getByText(/You can change it again on/)).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'New username' })).not.toBeInTheDocument();
    expect(backend.status('settler', null)).toBe('held');
  });

  it('warns when the recovery key was never confirmed and is not on this device', async () => {
    const { api } = member({ recovery_confirmed_at: null });
    renderApp('/settings', { api });
    expect(await screen.findByText(/never confirmed saving your recovery key/)).toBeInTheDocument();
    expect(await screen.findByText(/not stored on this device/)).toBeInTheDocument();
  });
});

describe('an interrupted sign-up', () => {
  it('offers to remove the empty sign-in and start again', async () => {
    const user = userEvent.setup();
    const backend = new FakeBackend();
    const api = createFakeApi(backend);
    await api.signInWithPhrase(generateRecoveryPhrase()); // signed in, but no profile was ever created
    renderApp('/account', { api });
    expect(await screen.findByRole('heading', { name: /sign-up didn't finish/i })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Remove it and start again' }));
    expect(await screen.findByText(/unfinished sign-up was removed/)).toBeInTheDocument();
    expect(backend.userCount()).toBe(0);
  });
});

describe('public profiles', () => {
  it('can be viewed without an account', async () => {
    const backend = new FakeBackend();
    backend.seedMember(generateRecoveryPhrase(), 'famous', { display_name: 'Famous One', bio: '<b>not bold</b>' });
    renderApp('/u/Famous', { api: createFakeApi(backend) });
    expect(await screen.findByText('Famous One')).toBeInTheDocument();
    // Bio is plain text: markup is shown, never run.
    expect(screen.getByText('<b>not bold</b>')).toBeInTheDocument();
  });

  it('says when nobody has that name', async () => {
    renderApp('/u/nobody_here', { api: createFakeApi() });
    expect(await screen.findByText('Nobody is called @nobody_here')).toBeInTheDocument();
  });
});
