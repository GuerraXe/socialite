import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderApp } from './helpers';

const SECTIONS = [
  { path: '/', name: 'Home', feature: null },
  { path: '/explore', name: 'Explore', feature: null },
  { path: '/new', name: 'Create Post', feature: null },
  { path: '/messages', name: 'Messages', feature: null },
  { path: '/notifications', name: 'Notifications', feature: null },
  { path: '/profile', name: 'Profile', feature: null },
];

describe('navigation', () => {
  it('lists the six main sections in order', () => {
    renderApp('/');
    const nav = screen.getByRole('navigation', { name: 'Main' });
    expect(within(nav).getAllByRole('link').map((a) => a.textContent)).toEqual(SECTIONS.map((s) => s.name));
  });

  it('offers settings and account controls', () => {
    renderApp('/');
    const nav = screen.getByRole('navigation', { name: 'Account and settings' });
    expect(within(nav).getByRole('link', { name: 'Settings' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /sign in or join/i })).toBeInTheDocument();
  });

  it('has a mobile tab bar with the same six destinations', () => {
    renderApp('/');
    const tabs = within(screen.getByRole('navigation', { name: 'Main (mobile)' })).getAllByRole('link');
    expect(tabs.map((a) => a.getAttribute('href'))).toEqual(['/', '/explore', '/new', '/messages', '/notifications', '/profile']);
  });

  it('has a skip link to the main content', () => {
    renderApp('/');
    expect(screen.getByRole('link', { name: 'Skip to content' })).toBeInTheDocument();
    expect(screen.getByRole('main')).toHaveAttribute('id', 'main');
  });

  it('marks only the current section with aria-current', () => {
    renderApp('/explore');
    const nav = screen.getByRole('navigation', { name: 'Main' });
    expect(within(nav).getByRole('link', { name: 'Explore' })).toHaveAttribute('aria-current', 'page');
    expect(within(nav).getByRole('link', { name: 'Home' })).not.toHaveAttribute('aria-current');
  });

  it('navigates on click and moves focus to the new heading', async () => {
    renderApp('/');
    const nav = screen.getByRole('navigation', { name: 'Main' });
    await userEvent.click(within(nav).getByRole('link', { name: 'Messages' }));
    const h1 = screen.getByRole('heading', { level: 1, name: 'Messages' });
    expect(h1).toHaveFocus();
    expect(document.title).toBe('Messages · SociaLite');
  });
});

describe.each(SECTIONS)('$name page', ({ path, name }) => {
  it('renders its heading and has no "not built yet" notice left', () => {
    const { container } = renderApp(path);
    expect(screen.getByRole('heading', { level: 1, name })).toBeInTheDocument();
    expect(container.querySelector('[data-unfinished]')).toBeNull();
  });
});

describe('pages', () => {
  it('Home without a Supabase connection says plainly that posts are unavailable', () => {
    renderApp('/');
    expect(screen.getByText('Posts are not available')).toBeInTheDocument();
  });

  it('Create Post without a Supabase connection offers no editor', () => {
    renderApp('/new');
    expect(screen.getByText('Posting is not available')).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });

  it('Messages and Notifications without a Supabase connection say they are unavailable', () => {
    renderApp('/messages');
    expect(screen.getByText('Not available')).toBeInTheDocument();
    expect(screen.getByText(/not end-to-end encrypted/)).toBeInTheDocument();
  });

  it('Profile asks a guest to sign in', () => {
    renderApp('/profile');
    expect(screen.getByText("You're not signed in")).toBeInTheDocument();
  });

  it('a public profile link without a Supabase connection says profiles are unavailable', () => {
    renderApp('/u/Alice_01');
    expect(screen.getByRole('heading', { level: 1, name: '@alice_01' })).toBeInTheDocument();
    expect(screen.getByText('Profiles are not available')).toBeInTheDocument();
  });

  it('an invalid username shows an error state', () => {
    renderApp('/u/Not-Valid!');
    expect(screen.getByRole('alert')).toHaveTextContent("That isn't a valid username");
  });

  it('Settings changes text size and remembers it', async () => {
    renderApp('/settings');
    await userEvent.click(screen.getByRole('radio', { name: 'Large' }));
    expect(document.documentElement.dataset.textSize).toBe('large');
    expect(JSON.parse(localStorage.getItem('socialite.preferences')!)).toEqual({ textSize: 'large', theme: 'system' });
  });

  it('Settings follows the device theme until Light or Dark is picked, and remembers the choice', async () => {
    renderApp('/settings');
    expect(screen.getByRole('radio', { name: 'Same as this device' })).toBeChecked();
    expect(document.documentElement.dataset.theme).toBeUndefined();
    await userEvent.click(screen.getByRole('radio', { name: 'Dark' }));
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(JSON.parse(localStorage.getItem('socialite.preferences')!)).toMatchObject({ theme: 'dark' });
    await userEvent.click(screen.getByRole('radio', { name: 'Light' }));
    expect(document.documentElement.dataset.theme).toBe('light');
    await userEvent.click(screen.getByRole('radio', { name: 'Same as this device' }));
    expect(document.documentElement.dataset.theme).toBeUndefined();
  });

  it('Settings asks a guest to sign in before showing account controls', () => {
    renderApp('/settings');
    expect(screen.getByText(/Sign in to change your profile/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /delete/i })).not.toBeInTheDocument();
  });

  it('Account page is honest that accounts need a Supabase connection', () => {
    renderApp('/account');
    expect(screen.getByText('Accounts are not available')).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });

  it('unknown addresses show a not-found page', () => {
    renderApp('/no/such/page');
    expect(screen.getByRole('heading', { level: 1, name: 'Page not found' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Go to Home' })).toBeInTheDocument();
  });
});
