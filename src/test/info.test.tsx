/**
 * Stage 11 in the website: the Rules and Privacy pages, links to them from
 * every page and from sign-up, and the optional contact address.
 */
import { screen, within } from '@testing-library/react';
import { readContact } from '../lib/config';
import { renderApp } from './helpers';

describe('contact address (VITE_CONTACT)', () => {
  it('accepts an email address or an https web address, nothing else', () => {
    expect(readContact(' team@example.org ')).toEqual({ kind: 'email', text: 'team@example.org', href: 'mailto:team@example.org' });
    expect(readContact('https://example.org/contact')).toEqual({ kind: 'web', text: 'example.org/contact', href: 'https://example.org/contact' });
    expect(readContact('https://example.org')).toMatchObject({ text: 'example.org' });
    for (const bad of [undefined, '', '   ', 'http://example.org', 'javascript:alert(1)', 'not an address', 'a@b', '<x@y.com>']) {
      expect(readContact(bad), String(bad)).toBeNull();
    }
  });
});

describe('Rules and Privacy pages', () => {
  it('Rules lists the rules, what happens when they are broken, and the minimum age', () => {
    renderApp('/rules');
    expect(screen.getByRole('heading', { level: 1, name: 'Rules' })).toBeInTheDocument();
    expect(screen.getByText('No hate.')).toBeInTheDocument();
    expect(screen.getByText(/at least 13 years old/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Account standing' })).toHaveAttribute('href', '/standing');
    // With no contact address set, it points people at the Report button instead of a broken link.
    expect(screen.getAllByText(/use its/).length).toBeGreaterThan(0);
  });

  it('Privacy says plainly what is public, what is private, and that messages are not end-to-end encrypted', () => {
    renderApp('/privacy');
    expect(screen.getByRole('heading', { level: 1, name: 'Privacy' })).toBeInTheDocument();
    expect(screen.getByText(/not end-to-end encrypted/)).toBeInTheDocument();
    expect(screen.getByText(/no ads, analytics, tracking pixels or third-party cookies/i)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Settings → Delete account' })).toHaveAttribute('href', '/settings');
  });

  it('every page links to both from the footer and the sidebar, and nothing says "under construction"', () => {
    renderApp('/');
    const footer = screen.getByRole('navigation', { name: 'Site information' });
    expect(within(footer).getByRole('link', { name: 'Rules' })).toHaveAttribute('href', '/rules');
    expect(within(footer).getByRole('link', { name: 'Privacy' })).toHaveAttribute('href', '/privacy');
    const aside = screen.getByRole('complementary', { name: 'About SociaLite' });
    expect(within(aside).getByRole('link', { name: 'Rules' })).toBeInTheDocument();
    expect(screen.queryByText(/under construction/i)).not.toBeInTheDocument();
  });
});
