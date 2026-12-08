import { useLayoutEffect, useRef } from 'react';
import { Link, NavLink, Outlet, useLocation } from 'react-router';
import { contact, supabaseConfig } from '../lib/config';
import { AccountControls } from './AccountControls';
import { ButtonLink } from './Button';
import { ConfigBanner } from './ConfigBanner';
import { Icon } from './Icon';
import { Logo } from './Logo';
import { MessageBanner } from './inbox/MessageBanner';
import { MAIN_NAV, SHORT_LABELS } from './navItems';
import { Panel } from './Panel';

import { APP_VERSION } from '../lib/version';
import { useInbox } from '../lib/inbox/InboxProvider';
import type { InboxCounts } from '../lib/inbox/api';
import { useAccount } from '../lib/account/AccountProvider';
import type { Account } from '../lib/account/api';
import { dateTime } from '../lib/safety/format';

/** The unread number shown on a nav item (Messages, Notifications), if any. */
function navCount(to: string, counts: InboxCounts): number {
  if (to === '/messages') return counts.messages;
  if (to === '/notifications') return counts.notifications;
  return 0;
}

function NavBadge({ count }: { count: number }) {
  if (count <= 0) return null;
  const text = count > 99 ? '99+' : String(count);
  return (
    <span className="nav-badge">
      <span aria-hidden="true">{text}</span>
      <span className="visually-hidden">, {text} unread</span>
    </span>
  );
}

function useMarkNavigation() {
  // After the first in-app navigation, PageHeader moves focus to the new h1.
  const location = useLocation();
  const first = useRef(true);
  useLayoutEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    document.body.dataset.navigated = 'true';
    window.scrollTo(0, 0);
  }, [location.pathname]);
}

/** Tells a suspended or banned member why most things don't work, and where to appeal. */
function StandingBanner({ account }: { account: Account }) {
  if (!account.suspended) return null;
  return (
    <div className="notice notice--warning" role="status">
      <strong>
        {account.banned
          ? 'Your account is banned.'
          : `Your account is suspended${account.suspension_ends_at ? ` until ${dateTime(account.suspension_ends_at)}` : ''}.`}
      </strong>{' '}
      Your profile and posts are hidden, and you can't post, comment, like, follow or message.{' '}
      <Link to="/standing">See why, or appeal</Link>
    </div>
  );
}

export function AppShell() {
  useMarkNavigation();
  const { counts } = useInbox();
  const { state } = useAccount();
  const account = state.status === 'ready' ? state.account : null;

  return (
    <>
      <a className="skip-link" href="#main" onClick={(e) => {
        // Hash routing owns "#…" links, so move focus by hand.
        e.preventDefault();
        document.getElementById('main')?.focus();
      }}>
        Skip to content
      </a>

      <header className="shell__topbar">
        <Logo size={28} />
        <div className="topbar__actions">
          <ButtonLink to="/settings" variant="ghost" size="icon" aria-label="Settings">
            <Icon name="settings" />
          </ButtonLink>
          <ButtonLink to="/account" variant="ghost" size="icon" aria-label="Account">
            <Icon name="signIn" />
          </ButtonLink>
        </div>
      </header>

      <MessageBanner />

      <div className="shell">
        <aside className="shell__sidebar">
          <div className="sidebar__brand">
            <Logo />
            <p className="sidebar__tagline">Social media, without the noise.</p>
          </div>

          <nav aria-label="Main">
            <ul className="plain nav-list">
              {MAIN_NAV.map((item) => (
                <li key={item.to}>
                  <NavLink to={item.to} end={item.to === '/'} className="nav-link">
                    <Icon name={item.icon} />
                    {item.label}
                    <NavBadge count={navCount(item.to, counts)} />
                  </NavLink>
                </li>
              ))}
            </ul>
          </nav>

          <nav aria-label="Account and settings">
            <p className="sidebar__section-label">You</p>
            <ul className="plain nav-list">
              <li>
                <NavLink to="/settings" className="nav-link">
                  <Icon name="settings" />
                  Settings
                </NavLink>
              </li>
              {account?.staff_role && !account.suspended && (
                <li>
                  <NavLink to="/moderation" className="nav-link">
                    <Icon name="shield" />
                    Moderation
                  </NavLink>
                </li>
              )}
            </ul>
          </nav>

          <div className="sidebar__account">
            <AccountControls />
          </div>
        </aside>

        <main id="main" className="shell__main" tabIndex={-1}>
          {supabaseConfig.status !== 'ok' && (
            <div className="shell__banner">
              <ConfigBanner config={supabaseConfig} />
            </div>
          )}
          {account && account.suspended && (
            <div className="shell__banner">
              <StandingBanner account={account} />
            </div>
          )}
          <Outlet />
          <footer className="site-footer">
            <nav aria-label="Site information" className="site-footer__links">
              <Link to="/rules">Rules</Link> · <Link to="/privacy">Privacy</Link>
            </nav>
            <span>SociaLite v{APP_VERSION} · chronological, ad-free, no algorithms</span>
          </footer>
        </main>

        <aside className="shell__aside" aria-label="About SociaLite">
          <Panel title="About">
            <p>
              A small community where posts show up in the order they were written. No ads, no ranking, no
              engagement tricks.
            </p>
          </Panel>
          <Panel title="How it works">
            <ul className="plain aside-facts">
              <li>Posts appear newest first. Nothing is ranked or hidden by an algorithm.</li>
              <li>
                Find people, posts and #tags with the search on <Link to="/explore">Explore</Link>.
              </li>
              <li>No email or password: your 24-word recovery key is your account.</li>
            </ul>
          </Panel>
          <Panel title="Community">
            <ul className="plain aside-links">
              <li>
                <Link to="/rules">Rules</Link>
              </li>
              <li>
                <Link to="/privacy">Privacy</Link>
              </li>
              {contact && (
                <li>
                  <a href={contact.href} {...(contact.kind === 'web' ? { target: '_blank', rel: 'noopener noreferrer' } : {})}>
                    Contact
                  </a>
                </li>
              )}
            </ul>
          </Panel>
        </aside>
      </div>

      <nav className="shell__tabbar" aria-label="Main (mobile)">
        <ul className="plain tabbar__list">
          {MAIN_NAV.map((item) => (
            <li key={item.to}>
              <NavLink to={item.to} end={item.to === '/'} className="tab-link">
                <span className="tab-link__icon">
                  <Icon name={item.icon} />
                  <NavBadge count={navCount(item.to, counts)} />
                </span>
                <span>{SHORT_LABELS[item.label] ?? item.label}</span>
              </NavLink>
            </li>
          ))}
        </ul>
      </nav>
    </>
  );
}
