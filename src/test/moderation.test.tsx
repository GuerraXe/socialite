/**
 * Stage 10 in the website: blocking, reporting, privacy settings, account
 * standing and appeals, message deletion, and the moderation pages, driven
 * through the real pages against the in-memory fake server, with members,
 * moderators and admins.
 *
 * The protection itself lives in the database and is proven against the real
 * migration in src/test/db/moderation.db.test.ts. These tests check that the
 * pages behave, and also call the api directly the way someone skipping the
 * page would, to show that a hidden button is never the only barrier.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AccountError } from '../lib/account/api';
import { createFakeApi, FakeBackend } from './fakeAccountApi';
import { createFakeInboxApi, fakeInbox } from './fakeInboxApi';
import { createFakeSafetyApi, type FakeSafetyApi } from './fakeSafetyApi';
import { renderApp } from './helpers';

/** alice and bob are members, mia is a moderator, ada is an admin; each has posted once. */
function community() {
  const backend = new FakeBackend();
  const alice = backend.seedMember('phrase-a', 'alice', { display_name: 'Alice A' });
  const bob = backend.seedMember('phrase-b', 'bob', { display_name: 'Bob B' });
  const mia = backend.seedMember('phrase-m', 'mia', { staff_role: 'moderator' });
  const ada = backend.seedMember('phrase-d', 'ada', { staff_role: 'admin' });
  const alicePost = backend.seedPost(alice.id, 'Hello from Alice');
  const bobPost = backend.seedPost(bob.id, 'Buy cheap pills at spam.example');
  return { backend, alice, bob, mia, ada, alicePost, bobPost };
}

function signedIn(backend: FakeBackend, userId: string | null, path = '/') {
  const api = createFakeApi(backend, userId);
  const r = renderApp(path, { api });
  return { ...r, api, safety: r.safety as FakeSafetyApi, user: userEvent.setup() };
}

/** Another person's own device on the same fake server. */
const device = (backend: FakeBackend, userId: string | null) => {
  const api = createFakeApi(backend, userId);
  return { safety: createFakeSafetyApi(api), inbox: createFakeInboxApi(api) };
};

const codeOf = async (p: Promise<unknown>) => {
  try {
    await p;
    return 'ok';
  } catch (err) {
    return err instanceof AccountError ? err.code : String(err);
  }
};

const postBy = (username: string) => screen.findByRole('article', { name: `Post by @${username}` });

describe('blocking', () => {
  it('explains what a block does, then hides both people from each other', async () => {
    const { backend, alice, bob } = community();
    backend.seedFollow(alice.id, bob.id);
    backend.seedFollow(bob.id, alice.id);
    const { user } = signedIn(backend, alice.id, '/u/bob');

    await user.click(await screen.findByRole('button', { name: 'Block' }));
    const confirm = screen.getByRole('group', { name: 'Block @bob?' });
    expect(within(confirm).getByText(/They aren't told/)).toBeInTheDocument();
    await user.click(within(confirm).getByRole('button', { name: 'Yes, block' }));

    expect(await screen.findByText('You blocked @bob')).toBeInTheDocument();
    expect(screen.queryByText('Buy cheap pills at spam.example')).not.toBeInTheDocument();
    // The follows both ways are gone.
    expect(backend.follows).toHaveLength(0);
  });

  it("looks to the blocked person like the profile doesn't exist", async () => {
    const { backend, alice, bob } = community();
    backend.blocks.push({ blocker: alice.id, blocked: bob.id, at: backend.stamp() });
    signedIn(backend, bob.id, '/u/alice');
    expect(await screen.findByText('Nobody is called @alice')).toBeInTheDocument();
    expect(screen.queryByText(/blocked/i)).not.toBeInTheDocument();
  });

  it('stops messages both ways, even when the page is skipped', async () => {
    const { backend, alice, bob } = community();
    const chat = await device(backend, bob.id).inbox.startDirect(alice.id);
    backend.blocks.push({ blocker: alice.id, blocked: bob.id, at: backend.stamp() });

    expect(await codeOf(device(backend, bob.id).inbox.startDirect(alice.id))).toBe('cannot_message');
    expect(await codeOf(device(backend, bob.id).inbox.send(chat, 'hello?'))).toBe('cannot_message');
    expect(await codeOf(device(backend, alice.id).inbox.send(chat, 'hi'))).toBe('cannot_message');
  });

  it('can be undone from the profile or from Settings', async () => {
    const { backend, alice, bob } = community();
    backend.blocks.push({ blocker: alice.id, blocked: bob.id, at: backend.stamp() });
    const { user } = signedIn(backend, alice.id, '/settings');

    const list = await screen.findByRole('list', { name: 'Blocked accounts' });
    expect(within(list).getByText('Bob B')).toBeInTheDocument();
    await user.click(within(list).getByRole('button', { name: 'Unblock @bob' }));
    expect(await screen.findByText("You haven't blocked anyone.")).toBeInTheDocument();
    expect(backend.blocks).toHaveLength(0);
  });

  it('offers Unblock on the profile of someone you blocked', async () => {
    const { backend, alice, bob } = community();
    backend.blocks.push({ blocker: alice.id, blocked: bob.id, at: backend.stamp() });
    const { user } = signedIn(backend, alice.id, '/u/bob');
    await user.click(await screen.findByRole('button', { name: 'Unblock @bob' }));
    expect(await screen.findByText('Buy cheap pills at spam.example')).toBeInTheDocument();
  });
});

describe('reporting', () => {
  it('reports a post with a reason; reporting it again keeps the first report', async () => {
    const { backend, alice, bobPost } = community();
    const { user } = signedIn(backend, alice.id, `/p/${bobPost.id}`);

    const post = await postBy('bob');
    await user.click(within(post).getByRole('button', { name: 'Report' }));
    await user.click(within(post).getByRole('button', { name: 'Send report' }));
    expect(within(post).getByRole('alert')).toHaveTextContent('Choose what is wrong.');

    await user.click(within(post).getByRole('radio', { name: /Spam or scam/ }));
    await user.type(within(post).getByRole('textbox', { name: /anything else/i }), 'Same link in 20 posts');
    await user.click(within(post).getByRole('button', { name: 'Send report' }));
    expect(await within(post).findByText(/your report was sent/i)).toBeInTheDocument();

    expect(backend.reports).toHaveLength(1);
    expect(backend.reports[0]).toMatchObject({ reporter_id: alice.id, target_type: 'post', reason: 'spam', details: 'Same link in 20 posts' });

    const again = await device(backend, alice.id).safety.report('post', bobPost.id, 'other', null);
    expect(again).toEqual({ id: backend.reports[0]!.id, already_reported: true });
  });

  it('has no Report button on your own posts or for guests, and the server refuses both anyway', async () => {
    const { backend, alice, alicePost } = community();
    signedIn(backend, alice.id, `/p/${alicePost.id}`);
    const mine = await postBy('alice');
    expect(within(mine).queryByRole('button', { name: 'Report' })).not.toBeInTheDocument();
    expect(await codeOf(device(backend, alice.id).safety.report('post', alicePost.id, 'spam', null))).toBe('not_allowed');
    expect(await codeOf(device(backend, null).safety.report('post', alicePost.id, 'spam', null))).toBe('not_signed_in');
  });

  it('reports a comment and a profile', async () => {
    const { backend, alice, bob, alicePost } = community();
    backend.seedComment(alicePost.id, bob.id, 'You are an idiot');
    const first = signedIn(backend, alice.id, `/p/${alicePost.id}`);
    const { user } = first;

    const comment = await screen.findByRole('article', { name: 'Comment by @bob' });
    await user.click(within(comment).getByRole('button', { name: 'Report' }));
    await user.click(within(comment).getByRole('radio', { name: /Harassment/ }));
    await user.click(within(comment).getByRole('button', { name: 'Send report' }));
    expect(await within(comment).findByText(/your report was sent/i)).toBeInTheDocument();

    first.unmount();
    const second = signedIn(backend, alice.id, '/u/bob');
    // The profile's own Report button comes before the posts' ones.
    await second.user.click((await screen.findAllByRole('button', { name: 'Report' }))[0]!);
    await second.user.click(screen.getByRole('radio', { name: /Impersonation/ }));
    await second.user.click(screen.getByRole('button', { name: 'Send report' }));
    await waitFor(() => expect(backend.reports.map((r) => r.target_type).sort()).toEqual(['comment', 'profile']));
  });

  it('lists your own reports on the account standing page, without moderator names', async () => {
    const { backend, alice, bobPost } = community();
    await device(backend, alice.id).safety.report('post', bobPost.id, 'spam', null);
    signedIn(backend, alice.id, '/standing');
    const list = await screen.findByRole('list', { name: 'Your reports' });
    expect(within(list).getByText(/Post · Spam or scam/)).toBeInTheDocument();
    expect(within(list).getByText('Waiting for review')).toBeInTheDocument();
    expect(within(list).getByText(/@bob: Buy cheap pills/)).toBeInTheDocument();
  });
});

describe('privacy settings', () => {
  it('hides the profile from guests when turned off', async () => {
    const { backend, alice } = community();
    const { user } = signedIn(backend, alice.id, '/settings');
    await user.click(await screen.findByRole('checkbox', { name: /show my profile and posts to people who aren't signed in/i }));
    await screen.findByText('Saved.');
    expect(backend.accounts.get(alice.id)!.visible_to_guests).toBe(false);

    signedIn(backend, null, '/u/alice');
    expect(await screen.findByText('Nobody is called @alice')).toBeInTheDocument();
  });

  it('makes follow lists private, but keeps the counts', async () => {
    const { backend, alice, bob } = community();
    backend.seedFollow(bob.id, alice.id);
    backend.accounts.get(alice.id)!.show_follow_lists = false;
    signedIn(backend, bob.id, '/u/alice');
    expect(await screen.findByText('@alice keeps their follow lists private.')).toBeInTheDocument();
    expect(screen.getByText('1 follower')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: '1 follower' })).not.toBeInTheDocument();

    signedIn(backend, bob.id, '/u/alice/followers');
    expect(await screen.findByText('@alice keeps their follow lists private')).toBeInTheDocument();
  });

  it('"Nobody can message me" refuses new chats, from the page and the api', async () => {
    const { backend, alice, bob } = community();
    const { user } = signedIn(backend, alice.id, '/settings');
    await user.click(await screen.findByRole('radio', { name: /^Nobody/ }));
    await screen.findByText('Saved.');

    const other = signedIn(backend, bob.id, '/u/alice');
    await other.user.click(await screen.findByRole('button', { name: 'Message @alice' }));
    expect(await screen.findByText("This member isn't accepting messages from you.")).toBeInTheDocument();
    expect(await codeOf(device(backend, bob.id).inbox.createGroup('Pals', [alice.id]))).toBe('cannot_message');
  });

  it('explains what deleting an account does to posts, messages and files', async () => {
    const { backend, alice } = community();
    signedIn(backend, alice.id, '/settings');
    const panel = await screen.findByRole('region', { name: 'Delete account' });
    expect(within(panel).getByText(/every message you sent/i)).toBeInTheDocument();
    expect(within(panel).getByText(/every photo and video you uploaded/i)).toBeInTheDocument();
    expect(within(panel).getByText(/reports you sent, with your name removed/i)).toBeInTheDocument();
  });
});

describe('deleting your own messages', () => {
  it('removes the message for everyone', async () => {
    const { backend, alice, bob } = community();
    const chat = await device(backend, alice.id).inbox.startDirect(bob.id);
    await device(backend, alice.id).inbox.send(chat, 'oops, wrong chat');
    await device(backend, bob.id).inbox.send(chat, 'hello');
    const { user } = signedIn(backend, alice.id, `/messages/${chat}`);

    const log = await screen.findByRole('log', { name: 'Messages' });
    await within(log).findByText('oops, wrong chat');
    // Only your own messages have Delete.
    expect(within(log).getAllByRole('button', { name: 'Delete this message' })).toHaveLength(1);
    await user.click(within(log).getByRole('button', { name: 'Delete this message' }));
    await user.click(within(log).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(within(log).queryByText('oops, wrong chat')).not.toBeInTheDocument());
    expect(fakeInbox(backend).messages.map((m) => m.body)).not.toContain('oops, wrong chat');

    const bobs = fakeInbox(backend).messages.find((m) => m.body === 'hello')!;
    expect(await codeOf(device(backend, alice.id).inbox.deleteMessage(bobs.id))).toBe('message_not_found');
  });
});

describe('who can moderate', () => {
  it('shows members a plain "for moderators" page and no Moderation link', async () => {
    const { backend, alice } = community();
    signedIn(backend, alice.id, '/moderation');
    expect(await screen.findByText('This page is for moderators')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Moderation' })).not.toBeInTheDocument();
  });

  it('asks guests to sign in', async () => {
    const { backend } = community();
    signedIn(backend, null, '/moderation');
    expect(await screen.findByRole('link', { name: 'Create an account' })).toBeInTheDocument();
  });

  it('refuses every moderation call from a member and a guest, even without the page', async () => {
    const { backend, alice, bob, bobPost } = community();
    const report = await device(backend, alice.id).safety.report('post', bobPost.id, 'spam', null);
    for (const who of [alice.id, null]) {
      const s = device(backend, who).safety;
      const want = who ? 'not_allowed' : 'not_signed_in';
      const calls: Promise<unknown>[] = [
        s.modReports('open', null),
        s.modReport(report.id),
        s.modMember('bob'),
        s.modLog(null, null),
        s.modAppeals('open', null),
        s.staff(),
        s.removePost(bobPost.id, 'spam'),
        s.restorePost(bobPost.id, 'x'),
        s.removeComment('c', 'x'),
        s.restoreComment('c', 'x'),
        s.clearProfile(bob.id, ['bio'], 'x'),
        s.suspend(bob.id, 3, 'x'),
        s.unsuspend(bob.id, 'x'),
        s.ban(bob.id, 'x'),
        s.unban(bob.id, 'x'),
        s.resolveReport(report.id, 'dismissed', null),
        s.decideAppeal('a', true, 'x'),
        s.setStaffRole('alice', 'admin'),
      ];
      for (const c of calls) expect(await codeOf(c)).toBe(want);
    }
    expect(backend.posts.find((p) => p.id === bobPost.id)!.deleted).toBe(false);
    expect(backend.accounts.get(bob.id)!.suspended).toBe(false);
    expect(backend.staff.has(alice.id)).toBe(false);
  });

  it('lets a moderator do everything except ban, and nothing to admins or themselves', async () => {
    const { backend, mia, ada, bob } = community();
    const s = device(backend, mia.id).safety;
    expect(await codeOf(s.ban(bob.id, 'spam'))).toBe('not_allowed');
    expect(await codeOf(s.setStaffRole('bob', 'moderator'))).toBe('not_allowed');
    expect(await codeOf(s.suspend(ada.id, 3, 'x'))).toBe('not_allowed');
    expect(await codeOf(s.suspend(mia.id, 3, 'x'))).toBe('not_allowed');
    expect(await codeOf(s.suspend(bob.id, 3, 'spam'))).toBe('ok');
  });
});

describe('moderators at work', () => {
  it('reviews a report and removes the post; the reporter sees the outcome', async () => {
    const { backend, alice, mia, bobPost } = community();
    await device(backend, alice.id).safety.report('post', bobPost.id, 'spam', 'Spam link');
    const mod = signedIn(backend, mia.id, '/moderation');
    const { user } = mod;

    expect(await screen.findByRole('link', { name: 'Moderation' })).toBeInTheDocument();
    await user.click(await screen.findByRole('link', { name: /Post by @bob/ }));
    expect(await screen.findByText('Still visible.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Ban @bob/ })).not.toBeInTheDocument(); // admins only

    await user.click(screen.getByRole('button', { name: 'Remove post' }));
    await user.click(screen.getAllByRole('button', { name: 'Remove post' }).at(-1)!);
    expect(await screen.findByText(/Write a short reason/)).toBeInTheDocument();
    await user.type(screen.getByRole('textbox', { name: /Remove post: reason/ }), 'Spam links are not allowed.');
    await user.click(screen.getAllByRole('button', { name: 'Remove post' }).at(-1)!);
    expect(await screen.findByText(/Removed by a moderator: Spam links are not allowed\./)).toBeInTheDocument();

    expect(backend.posts.find((p) => p.id === bobPost.id)).toMatchObject({ deleted: true, removal_reason: 'Spam links are not allowed.' });
    expect(backend.reports[0]!.status).toBe('actioned');
    expect(backend.actions.map((a) => a.action)).toEqual(['remove_post']);
    mod.unmount();

    signedIn(backend, alice.id, '/standing');
    expect(await screen.findByText('Action taken')).toBeInTheDocument();
    expect(screen.queryByText(/mia/)).not.toBeInTheDocument();
  });

  it('suspends a member, who sees why and appeals; the appeal is granted', async () => {
    const { backend, mia, bob } = community();
    const mod = signedIn(backend, mia.id, '/moderation/u/bob');
    await mod.user.click(await screen.findByRole('button', { name: 'Suspend @bob' }));
    const days = screen.getByRole('spinbutton', { name: /how many days/i });
    await mod.user.clear(days);
    await mod.user.type(days, '3');
    await mod.user.type(screen.getByRole('textbox', { name: /reason/ }), 'Repeated spam.');
    await mod.user.click(screen.getAllByRole('button', { name: 'Suspend @bob' }).at(-1)!);
    expect(await screen.findByRole('button', { name: 'Lift suspension' })).toBeInTheDocument();
    expect(backend.accounts.get(bob.id)).toMatchObject({ suspended: true, suspension_reason: 'Repeated spam.' });
    mod.unmount();

    // Bob sees a banner everywhere and the reason on his standing page, then appeals.
    const member = signedIn(backend, bob.id, '/');
    expect(await screen.findByText(/Your account is suspended until/)).toBeInTheDocument();
    await member.user.click(screen.getByRole('link', { name: 'See why, or appeal' }));
    // In the status box and next to the decision.
    expect(await screen.findAllByText('Reason: Repeated spam.')).toHaveLength(2);
    await member.user.click(screen.getByRole('button', { name: 'Appeal this decision' }));
    await member.user.type(screen.getByRole('textbox', { name: /should .* be changed/i }), 'That was my cousin on my phone.');
    await member.user.click(screen.getByRole('button', { name: 'Send appeal' }));
    expect(await screen.findByText('Appeal waiting for review')).toBeInTheDocument();
    expect(await codeOf(device(backend, bob.id).safety.appeal(backend.actions[0]!.id, 'again'))).toBe('already_appealed');
    member.unmount();

    const again = signedIn(backend, mia.id, '/moderation/appeals');
    expect(await screen.findByText(/That was my cousin/)).toBeInTheDocument();
    await again.user.click(screen.getByRole('button', { name: 'Grant appeal' }));
    await again.user.type(screen.getByRole('textbox', { name: /Grant appeal: reason/ }), 'Fair enough, welcome back.');
    await again.user.click(screen.getAllByRole('button', { name: 'Grant appeal' }).at(-1)!);
    await waitFor(() => expect(backend.accounts.get(bob.id)!.suspended).toBe(false));
    expect(backend.appeals[0]!.status).toBe('granted');
  });

  it("keeps a moderator's hands off admins, and admins can ban", async () => {
    const { backend, mia, ada, bob } = community();
    const mod = signedIn(backend, mia.id, '/moderation/u/ada');
    expect(await screen.findByText('Only an admin can act on moderators.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Suspend/ })).not.toBeInTheDocument();
    mod.unmount();

    const admin = signedIn(backend, ada.id, '/moderation/u/bob');
    await admin.user.click(await screen.findByRole('button', { name: 'Ban @bob' }));
    await admin.user.type(screen.getByRole('textbox', { name: /reason/ }), 'Spam bot.');
    await admin.user.click(screen.getAllByRole('button', { name: 'Ban @bob' }).at(-1)!);
    expect(await screen.findByRole('button', { name: 'Lift ban' })).toBeInTheDocument();
    expect(backend.accounts.get(bob.id)).toMatchObject({ banned: true, suspended: true });
  });

  it('lets an admin add a moderator, who then gets the tools', async () => {
    const { backend, ada, alice } = community();
    const admin = signedIn(backend, ada.id, '/moderation/team');
    await admin.user.type(await screen.findByRole('textbox', { name: 'Username' }), 'alice');
    await admin.user.click(screen.getByRole('button', { name: 'Add' }));
    const team = await screen.findByRole('list', { name: 'Team members' });
    await within(team).findByText(/@alice · moderator/);
    expect(backend.staff.get(alice.id)).toBe('moderator');
    admin.unmount();

    signedIn(backend, alice.id, '/moderation');
    expect(await screen.findByRole('group', { name: 'Which reports' })).toBeInTheDocument();
  });
});
