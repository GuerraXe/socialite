/**
 * BROWSER CHECK ONLY. Never part of the real site (the production build uses
 * index.html alone).
 *
 * Runs the real SociaLite pages in a real browser against the in-memory fake
 * server the automated tests use, seeded with members, posts, a photo, chats,
 * a report and a moderation team. scripts/browser-check.mjs drives it in
 * headless Chrome at desktop and phone sizes. Open it yourself with
 * `npm run dev`, then http://localhost:5173/e2e/?as=alice#/
 *
 *   ?as=alice | bob | carol | pia (private account) | mia (moderator) | ada (admin) | dave (suspended) | none (guest)
 *
 * It can't prove anything about the real database or Storage: those are
 * covered by src/test/db and the manual checks in docs/TESTING-ACCOUNTS.md.
 */
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createHashRouter, RouterProvider } from 'react-router';
import { PreferencesProvider } from '../src/lib/preferences';
import { AccountProvider } from '../src/lib/account/AccountProvider';
import { SocialProvider } from '../src/lib/social/SocialProvider';
import { InboxProvider } from '../src/lib/inbox/InboxProvider';
import { SafetyProvider } from '../src/lib/safety/SafetyProvider';
import { DeviceVault, memoryStore } from '../src/lib/identity/deviceVault';
import { generateRecoveryPhrase } from '../src/lib/identity/recovery';
import { routes } from '../src/routes';
import { createFakeApi, FakeBackend } from '../src/test/fakeAccountApi';
import { createFakeSocialApi } from '../src/test/fakeSocialApi';
import { createFakeInboxApi, fakeInbox } from '../src/test/fakeInboxApi';
import { createFakeSafetyApi } from '../src/test/fakeSafetyApi';
import '../src/styles/tokens.css';
import '../src/styles/base.css';
import '../src/styles/layout.css';
import '../src/styles/components.css';

const svg = (bg: string, label: string, w = 400, h = 400) =>
  'data:image/svg+xml;charset=utf-8,' +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="100%" height="100%" fill="${bg}"/><text x="50%" y="50%" font-size="${Math.round(h / 5)}" text-anchor="middle" dominant-baseline="middle" fill="#fff" font-family="sans-serif">${label}</text></svg>`,
  );

const backend = new FakeBackend();
const alicePhrase = generateRecoveryPhrase();
const alice = backend.seedMember(alicePhrase, 'alice', { display_name: 'Alice Archer', bio: 'Painter. Likes long walks and short posts.', avatar_path: 'alice/a.svg', header_path: 'alice/h.svg' });
const bob = backend.seedMember(generateRecoveryPhrase(), 'bob', { display_name: 'Bob Baker', bio: 'Bread, bikes and bad puns.' });
const carol = backend.seedMember(generateRecoveryPhrase(), 'carol');
const mia = backend.seedMember(generateRecoveryPhrase(), 'mia', { display_name: 'Mia (moderator)', staff_role: 'moderator' });
const ada = backend.seedMember(generateRecoveryPhrase(), 'ada', { display_name: 'Ada (admin)', staff_role: 'admin' });
// A private account: carol has asked to follow her.
const pia = backend.seedMember(generateRecoveryPhrase(), 'pia', { display_name: 'Pia Private', bio: 'Friends only.', is_private: true });
const dave = backend.seedMember(generateRecoveryPhrase(), 'dave', {
  suspended: true,
  suspension_ends_at: new Date(Date.now() + 3 * 864e5).toISOString(),
  suspension_reason: 'Spam links.',
});
backend.actions.push({
  id: backend.newId(), actor_id: mia.id, action: 'suspend', target_user_id: dave.id, target_username: 'dave', post_id: null,
  comment_id: null, report_id: null, appeal_id: null, reason: 'Spam links.', ends_at: dave.suspension_ends_at, details: null,
  created_at: backend.stamp(),
});

const files: Record<string, string> = {
  'alice/a.svg': svg('#d1005f', 'A'),
  'alice/h.svg': svg('#5f5850', 'header', 1500, 500),
  'alice/photo.svg': svg('#1d7340', 'photo', 800, 600),
};

backend.seedFollow(alice.id, bob.id);
backend.seedFollow(bob.id, alice.id);
backend.seedFollow(carol.id, alice.id);
backend.seedPost(bob.id, 'Fresh sourdough this morning. Recipe at https://example.com/bread');
const photoPost = backend.seedPost(alice.id, 'First painting of the season', backend.stamp(), {
  media: [{ id: backend.newId(), path: 'alice/photo.svg', kind: 'image', mime_type: 'image/webp', width: 800, height: 600, duration_ms: null, alt_text: 'A green canvas' }],
});
backend.likes.push({ user: bob.id, post: photoPost.id });
const c1 = backend.seedComment(photoPost.id, bob.id, 'Lovely colours!');
backend.seedComment(photoPost.id, alice.id, '@bob thank you!', c1.id);
const spam = backend.seedPost(carol.id, 'BUY CHEAP followers now at spam.example');
backend.seedPost(alice.id, 'Hello SociaLite 👋 @bob');
backend.seedPost(pia.id, 'Holiday photos, friends only');
backend.reports.push({
  id: backend.newId(), reporter_id: alice.id, target_type: 'post', target_id: spam.id, target_owner_id: carol.id, reason: 'spam',
  details: 'Same link everywhere', snapshot: { body: spam.body, author_username: 'carol', created_at: spam.created_at, media: [] },
  status: 'open', created_at: backend.stamp(), resolved_by: null, resolved_at: null, resolution_note: null,
});
const inbox = fakeInbox(backend);
const aliceBob = inbox.seedDirect(alice.id, bob.id, [[bob.id, 'Coffee tomorrow?'], [alice.id, 'Yes! 10am?'], [bob.id, 'Perfect.']]);
inbox.seedGroup(alice.id, 'Book club', [bob.id, carol.id]);
inbox.notify(alice.id, bob.id, 'like', { post_id: photoPost.id });
inbox.notify(alice.id, carol.id, 'follow');
backend.followRequests.push({ requester: carol.id, target: pia.id, at: backend.stamp() });
inbox.notify(pia.id, carol.id, 'follow_request');

const names: Record<string, string | null> = { alice: alice.id, bob: bob.id, carol: carol.id, mia: mia.id, ada: ada.id, dave: dave.id, pia: pia.id, none: null };
const as = new URLSearchParams(location.search).get('as') ?? 'none';
const api = createFakeApi(backend, names[as] ?? null);
const social = createFakeSocialApi(api);
const inboxApi = createFakeInboxApi(api);
const safety = createFakeSafetyApi(api);

// Real browsers need real pictures: serve seeded and uploaded files from memory.
const uploaded = new Map<string, string>();
const fileUrl = (path: string) => uploaded.get(path) ?? files[path] ?? svg('#c9c1b5', '?');
api.avatarUrl = fileUrl;
api.headerUrl = fileUrl;
social.mediaUrl = fileUrl;
const upload = social.uploadMedia.bind(social);
social.uploadMedia = async (path, file, type, opts) => {
  await upload(path, file, type, opts);
  uploaded.set(path, URL.createObjectURL(file));
};
const setAvatar = api.setAvatar.bind(api);
api.setAvatar = async (userId, oldPath, picture) => {
  const p = await setAvatar(userId, oldPath, picture);
  if (p && picture) uploaded.set(p, URL.createObjectURL(picture.blob));
  return p;
};

// For the driver script: inspect the fake server and the seeded recovery key.
// `bobSays` makes Bob send Alice a message, as if from his own phone.
Object.assign(window, {
  __socialite: { backend, inbox, alicePhrase, safety, bobSays: (text: string) => inbox.insertMessage(aliceBob, bob.id, 'text', text) },
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <PreferencesProvider>
      <AccountProvider api={api} vault={new DeviceVault(memoryStore())}>
        <SocialProvider api={social}>
          <InboxProvider api={inboxApi}>
            <SafetyProvider api={safety}>
              <RouterProvider router={createHashRouter(routes)} />
            </SafetyProvider>
          </InboxProvider>
        </SocialProvider>
      </AccountProvider>
    </PreferencesProvider>
  </StrictMode>,
);
