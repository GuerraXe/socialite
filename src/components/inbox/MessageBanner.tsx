import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router';
import { useAccount } from '../../lib/account/AccountProvider';
import type { ConversationDetails } from '../../lib/inbox/api';
import { personLabel } from '../../lib/inbox/format';
import { useInbox, useInboxSignal } from '../../lib/inbox/InboxProvider';
import { Avatar } from '../account/Avatar';

/** How long a banner stays before sliding away by itself. */
export const BANNER_MS = 6000;
const MAX_BANNERS = 3;

interface Banner {
  key: string;
  conversationId: string;
  from: string;
  avatar: string | null;
  group: string | null;
  text: string;
}

/**
 * A small banner that drops down from the top when a message arrives in a chat
 * you don't have open, like a text on a phone. Messages are never listed on the
 * Notifications page: this banner and the Messages tab's count announce them.
 */
export function MessageBanner() {
  const { api } = useInbox();
  const { state } = useAccount();
  const me = state.status === 'ready' ? state.userId : null;
  const { pathname } = useLocation();
  const [banners, setBanners] = useState<Banner[]>([]);
  const details = useRef(new Map<string, Promise<ConversationDetails | null>>());
  const timers = useRef(new Map<string, number>());
  const path = useRef(pathname);
  path.current = pathname;

  const dismiss = useCallback((key: string) => {
    setBanners((old) => old.filter((b) => b.key !== key));
    window.clearTimeout(timers.current.get(key));
    timers.current.delete(key);
  }, []);

  // Opening a chat clears its banners.
  useEffect(() => {
    setBanners((old) => old.filter((b) => pathname !== `/messages/${b.conversationId}`));
  }, [pathname]);

  useEffect(() => {
    const all = timers.current;
    return () => {
      for (const t of all.values()) window.clearTimeout(t);
    };
  }, []);

  // Signing out (or in as someone else) forgets everything.
  useEffect(() => {
    details.current.clear();
    setBanners([]);
  }, [me]);

  useInboxSignal((s) => {
    if (s.kind !== 'message' || !api || !me) return;
    if (s.sender_id === me || (s.message_kind && s.message_kind !== 'text')) return;
    if (path.current === `/messages/${s.conversation_id}`) return;
    let lookup = details.current.get(s.conversation_id);
    if (!lookup) {
      lookup = api.conversation(s.conversation_id).catch(() => null);
      details.current.set(s.conversation_id, lookup);
    }
    void lookup.then((d) => {
      if (path.current === `/messages/${s.conversation_id}`) return;
      const sender = d?.members.find((m) => m.id === s.sender_id)?.person;
      const banner: Banner = {
        key: s.id,
        conversationId: s.conversation_id,
        from: sender ? personLabel(sender) : 'Someone',
        avatar: sender?.avatar_path ?? null,
        group: d?.is_group ? (d.title ?? 'a group') : null,
        text: (s.body ?? 'Sent you a message').slice(0, 140),
      };
      setBanners((old) => [banner, ...old.filter((b) => b.key !== banner.key)].slice(0, MAX_BANNERS));
      timers.current.set(
        banner.key,
        window.setTimeout(() => dismiss(banner.key), BANNER_MS),
      );
    });
  });

  return (
    <div className="message-banners" role="region" aria-label="New messages" aria-live="polite">
      {banners.map((b) => (
        <div key={b.key} className="message-banner">
          <Link to={`/messages/${b.conversationId}`} className="message-banner__link" onClick={() => dismiss(b.key)}>
            <Avatar path={b.avatar} name={b.from} size={36} />
            <span className="message-banner__text">
              <span className="message-banner__from">
                {b.from}
                {b.group && <span className="message-banner__group"> in {b.group}</span>}
              </span>
              <span className="message-banner__body">{b.text}</span>
            </span>
          </Link>
          <button type="button" className="message-banner__close" onClick={() => dismiss(b.key)} aria-label={`Dismiss message from ${b.from}`}>
            ×
          </button>
        </div>
      ))}
    </div>
  );
}
