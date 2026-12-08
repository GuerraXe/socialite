# Moderation, privacy and safety (Stage 10)

This is the guide for running SociaLite's safety features: who can do what, how to make yourself the admin, what
the spam limits are, what stays private, and what happens when someone deletes their account.

Everything below is enforced by the **database** (migration
`supabase/migrations/20261210120000_moderation_privacy.sql`), not by the website. Hiding a button on the website is
only tidiness. If someone calls a moderator function directly, without the website, the database still answers
"not allowed". The automated tests prove it for every function, for members, signed-out visitors, moderators and
admins (`src/test/db/moderation.db.test.ts`, `src/test/moderation.test.tsx`).

---

## 1. Roles

| Role | Who | Can |
|---|---|---|
| **Visitor** | Not signed in | Read public profiles and posts (unless the member turned that off). Nothing else. |
| **Member** | Anyone with an account | Post, follow, message, **block**, **report**, change privacy settings, delete their own posts, comments and messages, see decisions about themselves and **appeal** each one once. |
| **Moderator** | Listed in the `staff` table | Everything a member can, plus: see reports, remove and restore posts and comments, clear profile details (name, bio, pictures), suspend members for 1–365 days and lift suspensions, decide appeals (except ban appeals), read the moderation history. |
| **Admin** | Listed in `staff` as admin | Everything a moderator can, plus: **ban** and lift bans, decide ban appeals, add and remove moderators. |

Safety rules between staff:

- Nobody can act on themselves, or decide a report about themselves.
- Moderators can't act on other moderators or admins. Only an admin can.
- Admins can't act on other admins, and can't make or remove admins from the website. Only you, the site owner, can do
  that in the SQL editor (below), so the team can never lock you out.
- Staff **cannot read private messages**. No function gives them access, and members can't report messages, so
  messages never reach the moderation tools.

Suspended and banned members:

- **Suspended:** can sign in, read, appeal, and delete their account. They can't post, comment, like, follow or message.
  Their profile and posts are hidden from everyone until the suspension ends. It ends by itself.
- **Banned:** the same as suspended, with no end date. Only an admin can lift it (directly, or by granting an appeal).
- They see a banner on every page and the reason on **Account standing** (`#/standing`). They never see which moderator
  decided.

---

## 2. Make yourself the admin (one time)

The website has no "make me admin" button, on purpose. Do this once, after you've created your own account on the site:

1. Open your project on [supabase.com](https://supabase.com/dashboard) → **SQL Editor** → **New query**.
2. Paste this, replacing `your_username` with your SociaLite username (lowercase, without the @):

   ```sql
   insert into public.staff (user_id, role)
   select id, 'admin' from public.profiles where username = 'your_username';
   ```

3. Click **Run**. It should say "Success. 1 row affected". (0 rows means the username is spelled differently.)
4. Reload the site. A **Moderation** link appears in the left sidebar.

To add moderators after that, use **Moderation → Team** on the site. To add another **admin**, or remove one, use the
SQL editor:

```sql
-- make someone an admin
insert into public.staff (user_id, role)
select id, 'admin' from public.profiles where username = 'their_username'
on conflict (user_id) do update set role = 'admin';

-- take someone off the team entirely
delete from public.staff where user_id = (select id from public.profiles where username = 'their_username');
```

---

## 3. The moderation pages

| Page | What it's for |
|---|---|
| **Reports** (`#/moderation`) | Reports waiting for review, newest first, with a filter for past ones. Open one to see the content as it was reported **and** as it is now, the reporter's reason, how many others reported the same thing, and the owner's past decisions. From there: remove or restore, clear profile details, suspend, ban (admins), dismiss, or mark handled. |
| **Appeals** | Appeals from members. Granting reverses the decision (lifts the suspension or ban, or brings back the post or comment). Denying keeps it. The member sees your note either way. |
| **Members** | Look someone up by username: account state, counts, recent posts (removed ones too), reports about them, and every past decision. |
| **History** | Every decision by anyone, newest first. It's **append-only**: nobody, not even an admin, can edit or delete it. |
| **Team** | Who's a moderator or admin. Admins can add and remove moderators here. |

Every decision needs a short **reason** (up to 500 characters). The member sees it, and it's kept in the history.
Dismissing a report takes an optional note, which the reporter doesn't see.

What removal does:

- **A post:** hidden at once, and its photos and video are **erased from storage for good** (a public file link can't
  be "hidden", only deleted). Restoring brings the words back, not the files.
- **A comment:** hidden, with its replies. Restoring brings them back.
- **Profile details:** the chosen parts (display name, bio, profile picture, header image) are cleared; pictures are
  erased. A username can't be cleared: suspend the member if it breaks the rules.
- Removing or acting on something also closes **every other open report** about the same thing.

### Optional: end suspensions on time automatically

Suspensions end by themselves whenever the member (or a moderator) next loads the site, which is good enough. If you'd
also like them lifted exactly on time, with an entry in the history, turn on Supabase's scheduler once:

1. Dashboard → **Database** → **Extensions** → search **pg_cron** → enable it.
2. **SQL Editor** → run:

   ```sql
   select cron.schedule('lift-expired-suspensions', '*/15 * * * *', 'select public.lift_expired_suspensions()');
   ```

That checks every 15 minutes. To stop it: `select cron.unschedule('lift-expired-suspensions');`

---

## 4. What members can do for themselves

- **Block** (on a profile → **Block**, with an explanation first). Both people disappear for each other: profiles,
  posts, comments, likes and follower lists. Neither can follow, like, comment on, repost, quote, message, or add the
  other to a group. Follows between them are removed. The blocked person isn't told; to them, the profile looks like it
  doesn't exist. Undo it from the profile or **Settings → Blocked accounts**.
- **Report** a post, comment or profile (**Report** under it). Pick a reason (spam, harassment, hate, violence, sexual
  content, self-harm, illegal, impersonation, other) and optionally explain. A copy of the content is kept with the
  report so moderators can still review it if it's deleted. The reported person is never told who reported them.
  Reporters see what happened to their reports on **Account standing**, without moderators' names or notes.
- **Delete** their own posts, comments and messages (a deleted message disappears for everyone in the chat).
- **Privacy settings** (Settings → Privacy):
  - *Show my profile and posts to people who aren't signed in* (on by default).
  - *Show who I follow and who follows me* (on by default). The counts stay public.
  - *Who can message me*: everyone (default), people I follow, or nobody. This controls new chats and being added to
    groups; chats you already have keep working.

---

## 5. Spam limits

New accounts (first 24 hours) get the lower number.

| What | Limit |
|---|---|
| Posts | 30 an hour (new: 10) |
| Comments | 60 an hour (new: 20) |
| Follows | 100 an hour (new: 30) |
| Likes | 300 an hour (new: 100) |
| Messages | 30 a minute and 300 an hour (new: 10 and 60) |
| New chats | 20 an hour (new: 5) |
| Photos in posts | 60 a day (new: 10) |
| Videos in posts | 3 a day (new: 1) |
| Files uploaded | 100 a day to post media (new: 30); 20 a day each for profile pictures and header images |
| Links | 10 per post, comment or message (new: 2) |
| Repeats | The same post a 3rd time in a day, the same comment a 4th time in an hour, or the same message into a 4th chat within an hour, is refused |
| Reports | 20 an hour, 100 a day |
| Blocks | 50 an hour |
| Sign-ups | 3 a day from one network address, and 100 an hour across the whole site |

Uploads are also checked for real file type and size (Stage 5). The sign-up limit stores the network address only as a
keyed hash (it can't be turned back into the address). The key is the Turnstile secret you already set up.

**Honest limits.** None of this stops a determined person with many network addresses. Turnstile (the bot check at
sign-up) and these limits make abuse slow and expensive, not impossible. A banned person can make a new account; the
sign-up limit and the new-account limits make that slower, and moderators can see a member's account age.

---

## 6. What stays private

A test (the "privacy audit" in `src/test/db/moderation.db.test.ts`) lists every column a signed-out visitor can read
and every function they can call, and fails if anything new appears.

**Public to everyone** (unless the member turned guest access off): username, display name, bio, pictures, join date,
counts, posts, comments, likes counts, and follow lists (unless turned off).

**Never public:**

- Private messages and who is in which chat: only the people in the chat can read them. Moderators can't.
- Recovery keys: never leave the member's device. The server only knows a derived address, which isn't readable by
  anyone through the API.
- Account and sign-in internals (the `auth` schema, the `private` schema, sign-up logs).
- Who blocked whom, who reported whom, reports, appeals and the moderation history, except to staff (and each member
  sees their own).
- Notifications and unread state: only their owner.

---

## 7. What happens when someone deletes their account

Settings → Delete account (the member types their username to confirm). Suspended and banned members can do it too.

| Data | What happens |
|---|---|
| Profile, picture, header | Deleted. Picture and header files are erased from storage. |
| Posts and comments | Deleted, with every reply to them, and likes on them. Other people's reposts of them show "This post is no longer available"; quotes keep the quoter's own words. |
| Photos and video they uploaded | Erased from storage. |
| Messages they sent | Deleted from every chat. Other people's messages stay; the deleted member shows as "Account unavailable". If they owned a group, the longest-standing member becomes the owner. |
| Follows, likes, blocks, notifications | Deleted. Everyone else's counts are corrected. |
| Appeals they made | Deleted. |
| Reports **they sent** | Kept, so moderators can finish them, but no longer linked to anyone. |
| Reports **about them** | Kept, but the saved copy of their content is erased. |
| Moderation history | Kept (it's append-only). Entries keep their old username so the record still makes sense. |
| Their username | Held for 30 days so nobody can impersonate them, then free. |
| Sign-up log entries | Only the keyed hash and time, never linked to an account; cleared after 2 days. |

---

## 8. After pulling this stage (setup steps)

1. `npx supabase db push` (adds the Stage 10 tables, rules and limits).
2. `npx supabase functions deploy create-profile` (it now passes the sign-up limit to the database).
3. Make yourself the admin (section 2).
4. Optional: the pg_cron job (section 3).
