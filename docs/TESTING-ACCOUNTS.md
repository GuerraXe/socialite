# Testing accounts, profiles, the feed, interactions and moderation, start to finish

There are two kinds of testing:

- **Part A: automated tests.** These run on your PC in about 30 seconds. They don't need a Supabase account.
- **Part B: the real thing.** You set up a free Supabase test project once, then click through every journey yourself.

---

## Part A: automated tests (no setup)

In the `SociaLite` folder:

```
npm install
npm test
```

You should see **649 passed**. Here is what each group proves:

| Test file | What it proves |
|---|---|
| `src/test/db/identity.db.test.ts` (50 tests) | Runs the **real database migration** inside a real Postgres engine (PGlite) and signs in as different fake users. It proves usernames are unique ignoring case, that look-alikes (`a1ice` vs `alice`) and reserved names are refused, and that **users can't edit or delete anyone else's profile**, can't rename themselves without the rules, and can't upload into another user's picture folder. It also checks that every table has row-level security turned on and that no column stores a recovery secret. |
| `src/test/db/social.db.test.ts` (32 tests) | The **posts, follows and feeds rules** on the real database. Signed-out visitors can read public posts, profiles and follower lists but can't post or follow. Members can only post and follow **as themselves**. Only the author can delete a post, and it then disappears for everyone. A suspended member's posts vanish. The Home feed holds only people you follow plus you, newest first, and paging never skips or repeats a post, even when two posts share the same second. "Most followed" is sorted by follower count and nothing else. Counts stay correct (including after an account is deleted). The spam limits hold (30 posts and 100 follows an hour). Header images can only go into your own folder. |
| `src/test/db/interactions.db.test.ts` (48 tests) | The **photos, video, likes, comments and reposts rules** on the real database. A post's files must already be in **your own** upload folder (never someone else's), of an allowed type and size, at most 4 photos or 1 video; type and size are read from storage, not trusted from the browser. Videos are capped at 60 seconds and 3 a day. **Only the author can edit or delete a post or comment**; nobody can remove someone else's like or repost. Counts are kept by the database. Replies stay one level deep. Reposts vanish when the original is deleted; quotes say it's gone. Guests can read everything but write nothing. |
| `src/test/db/messages.db.test.ts` (44 tests) | The **messages, group chat and notification rules** on the real database. Signed-out visitors can't reach any of it. A signed-in member who isn't in a conversation **can't read, list or write into it** by any route (tables or functions). Nobody can send as someone else, back-date or edit a message, or change memberships directly. Someone added to a group sees only what's said after they joined; someone removed loses everything. Only the owner can add, remove or rename; ownership passes on when the owner leaves; empty groups are deleted. Every notification type is written by the database, never about your own actions, taken back on unlike/unfollow/undo, visible only to its recipient, and marked read only by them. It also checks what Realtime would deliver to each person, the spam limits, and that the website's message and group-name rules match the database's. |
| `src/test/db/moderation.db.test.ts` (55 tests) | The **blocking, reporting, moderation, privacy and spam rules** on the real database. A block hides both people from each other everywhere (profiles, posts, comments, reposts, notifications, chats) and stops follows, comments and messages both ways. Privacy settings hide profiles from guests, hide follow lists, and refuse new chats. **Every moderator function refuses members ("not allowed") and signed-out visitors**; moderators can't ban, act on staff or on themselves; admins can't act on admins. Removals, suspensions, bans, appeals (once each) and the append-only history behave as documented. Each spam limit (new accounts, repeats, links, uploads, sign-ups per address) is tested. A **privacy audit** lists every column and function a signed-out visitor can reach and fails if anything new appears. |
| `src/test/db/search.db.test.ts` (9 tests) | The **search rules** on the real database. People are found by username or display name in the stated order (exact username first), `%` and `_` are treated as ordinary characters, and results stop at 50. Posts must contain every word (word starts count, `#` and capitals are ignored), newest first, paging without repeats. **Search never shows anything the normal pages hide**: blocked, suspended and guest-hidden members, and deleted posts. |
| `src/test/db/private.db.test.ts` (13 tests) | The **private account and read-receipt rules** on the real database. Strangers and guests can't see a private account's posts, likes, comments, media or follow lists by any route, but can find the profile; following sends a request instead; only the owner can accept or decline; accepting makes the follow and tells the requester; going public accepts everyone waiting; a block clears requests; private posts can't be reposted or quoted. Messages no longer create notifications. Read marks are shown only when **both** people have read receipts on. |
| `src/test/db/commentLikes.db.test.ts` (8 tests) | **Hearts on comments**: one per member per comment, only as yourself, only on comments you can see (not deleted, not across a block, not on a private account you don't follow, not while suspended), counted by the database, a "liked your comment" notification (never for your own), all taken back on un-heart or account deletion, and a 300-an-hour limit. |
| `src/test/db/media-parity.db.test.ts` | The website's media and comment limits match the database's exactly (sizes, lengths, counts, the storage bucket). |
| `src/test/db/rules-parity.db.test.ts` | The website's form checks (names, bios, **post text**) agree exactly with the database's rules. |
| `src/test/functions/functions.test.ts` (21 tests) | The two server functions (`create-profile`, `delete-account`), connected to the real database rules. It proves they refuse requests without a valid login, refuse sign-ups when the bot check fails or isn't set up, and **only ever act on the caller's own account**, even if a request names someone else. It also checks the limit of 3 new accounts a day per network address. |
| `src/test/identity.test.ts` | The 24-word key is random and valid, a pasted key or recovery file reads back correctly, typos are explained, and the sign-in signature proves the key **without containing it**. |
| `src/test/deviceVault.test.ts` | The optional copy of the key kept on the device is encrypted, never written as plain text, uses a key the page can't export, and is erased on sign-out. |
| `src/test/accountApi.test.ts`, `src/test/socialApi.test.ts` | The website calls Supabase the documented way, pages correctly, and turns database errors into plain words. |
| `src/test/socialFormat.test.ts` | Times read "5m" / "3h" / "20 Nov". Only real `http`/`https` addresses become links (never `javascript:`), and `@names` link to profiles. |
| `src/test/social.test.tsx` (24 tests) | The social pages clicked through: guests browse Home, profiles and follower lists, and pressing **Follow** or opening **Create Post** asks them to make an account. Members get the Following/Everyone feeds, **Load older**, posting, deleting, follow/unfollow with live counts, Explore's three lists, and header images. |
| `src/test/media.test.ts` | Files are recognised by their **actual bytes** (a web page renamed `.jpg` is refused; iPhone HEIC and `.mov` files get an explanation). Photos shrink to 1600 px. Uploads report progress, survive failures and can be cancelled. Share links have the right address. |
| `src/test/interactions.test.tsx` (39 tests) | Every interaction clicked through: photos with previews and descriptions, a photo-only post, refused files, the 4-photo and no-mixing rules, upload progress, a failed upload retried, cancelling, leftover uploads cleaned up, video checks, likes (put back if saving fails), comments and replies, editing and deleting your own (and no buttons on other people's), reposts, quotes, single-post pages, copy link, and guests asked to join. |
| `src/test/messages.test.tsx` (33 tests) | Messaging and notifications clicked through, with a second member acting at the same time: starting a chat from a profile, sending (Enter, Shift+Enter, a failed send keeps the draft), messages arriving **live**, unread markers in the list and the nav, loading older messages, groups (create, add, remove, rename, leave, owner hand-over, a removed member's open chat closing), outsiders refused, the "not end-to-end encrypted" wording, the fallback when the live connection is down, and every notification type with marking read. |
| `src/test/moderation.test.tsx` (22 tests) | Stage 10 clicked through with members, a moderator and an admin: blocking (with its explanation, unblocking from the profile and Settings), reporting posts, comments and profiles, privacy settings, deleting your own messages, the account-deletion explanation, a report reviewed and a post removed, a suspension appealed and granted, a ban, adding a moderator. It also calls every moderator function **directly, skipping the page**, as a member and as a guest, and checks each one is refused. |
| `src/test/search.test.tsx` (8 tests) | Search clicked through: the search box, people and post results, an address that opens results directly (so they survive a refresh), "nothing found" wording, following a **#hashtag** link, and "Show all" for long people lists. |
| `src/test/info.test.tsx` (4 tests) | The Rules and Privacy pages, their links from every page, no "under construction" left anywhere, and the optional contact address accepting only an email or an `https://` address. |
| `src/test/private.test.tsx` (11 tests) | Private accounts, follow requests, the message banner and Sent/Seen clicked through: the locked profile, Follow → Requested → cancel, Accept and Decline on Notifications, going public, search marking private accounts and putting people you follow first, banners opening the chat (and never for the chat you're reading), **Sent then Seen** shown under the bubble (never over the words), no Seen when read receipts are off. |
| `src/test/commentLikes.test.tsx` (4 tests) | Comment hearts clicked through: on your own and others' comments, taking one back, the author's notification, putting it back when saving fails, and guests asked to join. `src/test/embeds.test.ts` checks every database join to profiles names its link (the cause of the first live comment bug). |
| `src/test/preferences.test.ts`, `src/test/contrast.test.ts` | Text size and **dark mode** are saved on the device, applied before the page draws, and every text colour meets WCAG AA contrast in **both** light and dark. |
| `src/test/accountFlows.test.tsx` (24 tests) | Every journey clicked through as a person would: sign up, duplicate username, restore on a second "device" (by typing the words and by opening the file), wrong key, unknown key, sign out, delete, change name/bio/username, and an interrupted sign-up. |

Other useful commands: `npm run typecheck`, `npm run build` (also scans the built site for secret keys).

---

## Part B: the complete process on a real Supabase project

### B1. One-time setup (about 20 minutes)

**1. Create a Supabase test project.** At https://supabase.com, sign in and create a project named `socialite-dev`.
Write down the **database password** it asks you to choose.

**2. Turn on the sign-in method.** In the project dashboard:
- **Authentication → Sign In / Providers → Web3 Wallet**: turn on **Ethereum**. (SociaLite only borrows Ethereum's
  signature method. No wallet, money or blockchain is involved, and users never see the word.)
- On the same page, turn **off** the **Email** provider and **Anonymous sign-ins**.
- Leave **"Allow new users to sign up"** switched **on**. It's needed for Web3 sign-ups too.

**3. Tell Supabase your website's address.** **Authentication → URL Configuration**:
- **Site URL:** `http://localhost:5173`
- **Redirect URLs:** add `http://localhost:5173/**`
- Later, for the live site, also add `https://<your-github-name>.github.io/socialite/**`

**4. Copy the two public values into the website.** Copy `.env.example` to `.env.local` and fill in:
- `VITE_SUPABASE_URL` from **Project Settings → Data API**
- `VITE_SUPABASE_PUBLISHABLE_KEY` from **Project Settings → API Keys** (it starts with `sb_publishable_`)
- `VITE_TURNSTILE_SITE_KEY=1x00000000000000000000AA`. This is Cloudflare's official **testing** key, and it always
  passes. You'll swap in your real Turnstile key before launch.

**5. Send the database rules and the two server functions to Supabase.** You don't need to install anything extra,
because `npx` downloads the Supabase command-line tool for you. In the `SociaLite` folder:

```
npx supabase login
npx supabase link --project-ref <your-project-ref>
npx supabase db push
```

- `login` opens your browser so you can approve access.
- Your **project ref** is the random part of your project URL: `https://<project-ref>.supabase.co`.
- `db push` asks for the database password from step 1, then applies `supabase/migrations/`.

Then set the functions' settings. Copy `supabase/functions/.env.example` to `supabase/functions/.env`. That file
is never committed. Fill it in like this:

```
TURNSTILE_SECRET_KEY=1x0000000000000000000000000000000AA
ALLOWED_ORIGINS=http://localhost:5173
```

The secret above is Cloudflare's official always-pass **testing** secret. Then run:

```
npx supabase secrets set --env-file supabase/functions/.env
npx supabase functions deploy create-profile
npx supabase functions deploy delete-account
```

If a deploy command complains that Docker isn't running, add `--use-api` to the end of it.

**6. Start the site:** `npm run dev`, then open http://localhost:5173. **Settings → Connection** should say **Connected**.

> You'll need a second browser to act as "another device". A **private/incognito window** works: it doesn't share
> sign-ins with the normal window. Or use a different browser, such as Edge plus Chrome.

### B2. Walk through every journey

Tick each one off as you go.

**1. Sign up**
1. Click **Sign in or join**. You're on **Create account**.
2. Type a username such as `Tester_One`. It's shown as `@tester_one is available`, because capitals are turned into
   small letters.
3. Optionally add a display name, a picture and a bio. Click **Create Account**.
4. You see **Save your recovery key** with 24 words. Click **Download recovery file**, and check that
   `socialite-recovery-tester_one.txt` is in your Downloads folder.
5. **Continue** stays greyed out until you tick **I have saved my recovery key**. Tick it and continue.
6. You land on **Profile**, with your name, picture and bio.
   - Expected in the dashboard: **Authentication → Users** shows one new user identified by an address
     (`0x…`), with no email. **Table Editor → profiles** has your row, with no key, phrase or password column.

**2. It remembers you.** Close the tab and open http://localhost:5173 again. You're still signed in, and nothing
was asked.

**3. Duplicate usernames.** In the private window, start **Create account**:
- `TESTER_ONE` shows **"That username is taken."**
- `tester_0ne` (zero instead of o) or `tester__one` shows **"Too similar to an existing username"**.
- `admin` or `support` shows **"That name is reserved."**

**4. Restore on another device.** Still in the private window: **Restore account** → **Open recovery file…** →
choose the downloaded file → **Restore account**. You land on the *same* profile. Also try pasting the 24 words
instead of opening the file, and try one wrong word: you get a clear message saying which word is wrong.

**5. You can't take over an account by its username.** Look at **Restore account**: it has no username box at all.
Only the 24-word key signs in, and a key signs in only to the account it created. Step 9 also shows that a key with
no account is refused.

**6. Edit your profile.** **Settings → Profile**: change the display name, bio and picture, then **Save profile**.
In the other window, open `http://localhost:5173/#/u/tester_one`: anyone (even signed out) sees the changes.

**7. Change your username.** **Settings → Username**: change it to `tester_two` and confirm.
- The panel now says when you can change it again (in 30 days).
- In the other window, trying to sign up as `tester_one` says it's **on hold**, so nobody can impersonate you.

**8. Sign out.** **Settings → This device → Sign out of this device** shows a warning about your recovery key. Then
you're signed out. Restore again with your file to get back in.

**9. Delete the account.** **Settings → Delete account**: the button stays disabled until you type your username
exactly. After deleting:
- you're signed out, with "Your account has been deleted."
- **Authentication → Users** and **profiles** no longer have it;
- restoring with the old file says **"No SociaLite account uses this recovery key"**;
- signing up with that username says it's **on hold** for 30 days.

**10. Optional: the bot check.** In `supabase/functions/.env`, set `TURNSTILE_SECRET_KEY=2x0000000000000000000000000000000AA`
(Cloudflare's always-*fail* testing secret). Run `npx supabase secrets set --env-file supabase/functions/.env`,
then try to sign up. You get *"The 'are you human' check failed."* Put the passing secret back afterwards.

**11. Optional: the security advisor.** **Advisors → Security Advisor** in the dashboard should show no errors for the
`profiles`, `reserved_usernames`, `username_holds`, `posts` or `follows` tables.

### B3. Profiles, follows and the feed (Stage 4)

**Update the test project first.** The new database rules and the header-image storage are in a new migration file.
`delete-account` changed too: it now also removes header images. In the `SociaLite` folder:

```
npx supabase db push
npx supabase functions deploy delete-account
```

`db push` lists `20261207120000_social.sql` and asks to apply it. Answer **Y**. Then restart `npm run dev`.

You need **two accounts** for this, one per window: for example `tester_one` in the normal window and `tester_b` in the
private window. Sign up the second one if you haven't.

**1. Browse without an account.** In a third window (or sign the private window out), open http://localhost:5173.
- **Home** says you're browsing as a guest and shows everyone's posts, newest first.
- Click a name on a post. Their **profile** opens, with picture, header, bio, join date, counts and posts.
- Press **Follow**. It asks you to **create an account**, and nothing is followed.
- **Create Post** asks you to create an account and shows no editor.

**2. Post.** As `tester_one`: **Create Post**, type `Hello from tester one! https://example.com @tester_b`,
press **Publish**.
- You land on **Home** with "Your post is published." and the post at the top.
- The address and `@tester_b` are links.
- Expected in the dashboard: **Table Editor → posts** has the row, with `author_id` = your user id.

**3. Follow and the Home feed.** As `tester_b`: open `#/u/tester_one` → **Follow**.
- The follower count goes up by one, and it says "You follow @tester_one".
- **Home** (Following) now shows tester_one's post. **Everyone** shows all posts.
- Press **Unfollow**: the count goes down, and Home no longer shows tester_one's posts. Follow again.

**4. Follower lists.** On tester_one's profile, click **1 follower**: tester_b is listed. **Following** shows the other
direction. Both work signed out too.

**5. Explore.** **Recent posts** shows everyone's newest posts. **New members** lists accounts newest first.
**Most followed** lists only accounts with followers, sorted by the follower count shown on each.

**6. Header image.** **Settings → Profile → Choose a header image** → pick a wide photo → **Save profile**. Your profile
shows it across the top. **Remove header** takes it away. In the dashboard, **Storage → headers** has a folder
named after your user id.

**7. Delete a post.** On one of your own posts, **Delete** → **Yes, delete**. It disappears from Home, your profile and
the other window (after a refresh). Other people's posts have no Delete button.

**8. Paging.** Write a few more posts. Pages hold 20 posts, so to see **Load older** you need more than 20 posts in total.
The spam limit allows 30 posts an hour per account, so two accounts can easily reach that.

**9. The rules hold even for a tampered browser.** Optional, for the curious. In the dashboard's **SQL Editor**:

```sql
-- Run as a signed-out visitor: allowed to read, refused to write.
set role anon;
select count(*) from public.posts;
insert into public.posts (body) values ('sneaky');   -- ERROR: permission denied
reset role;
```

### B4. Photos, video, likes, comments and reposts (Stages 5–6)

**Update the test project first.** A new migration adds photos/video, likes, comments and reposts, plus the
`post-media` storage bucket. `delete-account` changed again: it now also removes a member's post photos and videos.

```
npx supabase db push
npx supabase functions deploy delete-account
```

`db push` lists `20261208120000_media_interactions.sql`. Answer **Y**. Then restart `npm run dev`. In the dashboard,
**Storage** should now list a `post-media` bucket (public, 45 MB limit).

Use the same two accounts as B3: `tester_one` in the normal window, `tester_b` in the private window.

**1. Photos.** As `tester_one`: **Create Post** → **Add photos or a video** → choose 2 phone photos.
- Each shows a preview and a line like `1600×1200 · 380 KB (was 3.1 MB)`. That's the shrinking at work.
- Type a description under one photo (for people using screen readers).
- Press **Publish**. You see a progress bar, then Home with your post and its two photos side by side.
- Click a photo: it opens full size in a new tab. Download it and check its properties: there is **no location**.
- Try a third time with **5 photos**: only 4 are kept, and it says why. Try a photo **plus a video**: refused, with a reason.
- Rename any non-picture file (a `.txt`) to `test.jpg` and choose it: it is refused as "isn't a photo or video".

**2. Upload problems.** Choose a photo, then turn Wi-Fi off and press **Publish**. The photo is marked as failed and
the button says **Try again**. Turn Wi-Fi on and press it: only the failed photo is sent again, then the post appears.
During a long upload, **Cancel upload** stops it and nothing is posted.

**3. Video.** Choose a short MP4 (under 60 seconds and 45 MB). It shows its length, and a note that videos keep
their recorded location. Publish: the video plays only when pressed. A 2-minute video is refused (too long).
An iPhone `.mov` is refused with how to fix it. Each account may post **3 videos a day**.

**4. Likes.** As `tester_b`: press the heart on `tester_one`'s post. The count goes up and the heart turns pink.
Refresh the page: still liked. Press again to unlike. Signed out, pressing the heart asks you to create an account.

**5. Comments and replies.** Open the post (click its time, or the speech-bubble). As `tester_b`, add a comment. As
`tester_one`, press **Reply** under it. Replies sit under the comment. Press **Reply** on a reply: the box starts with
`@tester_b`. Edit your own comment (it shows "edited"). Other people's comments have no Edit or Delete. Deleting a
comment also removes its replies, after asking.

**6. Reposts and quotes.** As `tester_b`, press the repost arrows → **Repost**. On `tester_b`'s profile the post appears
with "You reposted". Press the arrows again → **Undo repost**. Then the arrows → **Quote with your own words**, type
something, and Publish: your words appear with the original shown small underneath.

**7. Editing and deleting.** As `tester_one`, press **Edit** on your post, change the words, **Save**: it shows "edited".
There is no Edit or Delete on `tester_b`'s posts. **Delete** a post with photos: in the dashboard, **Storage →
post-media → your folder**, its files are gone.

**8. Sharing.** Press **Link** on a post: the address (`…/#/p/…`) is copied. Paste it into a signed-out window: the
post and its comments open for anyone.

### B5. Messages, group chats and notifications (Stages 7 and 9)

**Update the test project first.** A new migration adds conversations, messages and notifications, and turns on
live updates for them. No function needs redeploying this time.

```
npx supabase db push
```

`db push` lists `20261209120000_messages_notifications.sql`. Answer **Y**. Then restart `npm run dev`. To check live
updates are on: in the dashboard, **Database → Publications → supabase_realtime** should list `messages` and
`notifications`.

You need **three** accounts for groups: `tester_one` (normal window), `tester_b` (private window), and a third,
`tester_c`, in a different browser (Edge if you use Chrome, or the other way round). Create `tester_c` the same way
as in B2.

**1. A private chat, live.** As `tester_one`, open `tester_b`'s profile → **Message**. Type "hello" and press Enter.
In `tester_b`'s window, **without refreshing**: the Messages tab shows a red **1**. Open **Messages**: the chat with
`tester_one` is at the top in bold, with "hello" as its preview. Open it and reply. Your reply appears in
`tester_one`'s window within a second or two, also without refreshing. Shift+Enter makes a new line; Enter sends.
Each message shows its time.

**2. Privacy.** Copy the conversation's address (`…/#/messages/…`) from `tester_one`'s address bar and open it as
`tester_c`: it says "This conversation isn't available", and none of the messages show. Open it signed out: it asks
you to create an account.

**3. A group.** As `tester_one`: **Messages → New message**. Add `tester_b` and `tester_c` by username. A **Group
name** box appears. Name it, then **Create group of 3**. All three see the group, and "tester_one added …" lines.
Send messages from each window: everyone sees them live, with the sender's name.
- As `tester_b` (not the owner), open **Group info**: there are no Remove, Add or Rename controls, only **Leave group**.
- As `tester_one` (owner): **Group info** → rename the group (everyone sees the new name), remove `tester_c` (their
  open chat changes to "isn't available", and they get a notification saying they were removed), then add them back
  (they see only messages from now on, not the old ones).
- As `tester_one`, **Leave group**: `tester_b` becomes the owner (their Group info now has the controls).

**4. Notifications.** As `tester_b`, follow `tester_one`, like one of their posts, comment on it, and repost it.
In `tester_one`'s window the Notifications tab counts up **live**. Open **Notifications**: each one says who did
what, with the start of the comment. Unread ones are tinted. Click one: it opens the post and is marked read. Use
**Mark read** on one, then **Mark all as read**: the badge goes away. Have `tester_b` unlike the post: that
notification disappears.

**5. Message notifications.** Send `tester_one` three messages from `tester_b` while `tester_one` is on another page.
Notifications shows **one** line, "tester_b sent you 3 new messages", not three. Opening the chat marks it read.

**6. Database check (optional).** In the dashboard, **Table Editor → messages**: rows have `sender_id` set to the
right account. You (the database owner) **can** read the text here. That's what "not end-to-end encrypted" means, and
the site says so on every conversation.

### B6. Blocking, reporting, privacy and moderation (Stage 10)

**Update the test project first.** A new migration adds blocks, reports, the moderation tables, privacy settings
and the spam limits, and the `create-profile` function changed (it now limits sign-ups per network address):

```
npx supabase db push
npx supabase functions deploy create-profile
```

`db push` lists `20261210120000_moderation_privacy.sql`. Answer **Y**. Then restart `npm run dev`.

**Make `tester_one` the admin.** Dashboard → **SQL Editor** → **New query**, paste, **Run** (it should say 1 row):

```sql
insert into public.staff (user_id, role)
select id, 'admin' from public.profiles where username = 'tester_one';
```

Reload `tester_one`'s window: a **Moderation** link appears in the left sidebar. `tester_b` and `tester_c` don't have
it, and typing `…/#/moderation` as them shows "This page is for moderators". (That page is only tidiness: the
database refuses every moderator action from them anyway, which the automated tests prove.)

> **Heads-up:** accounts less than a day old get lower spam limits (10 posts an hour, 2 links per post, 5 new chats
> an hour, …; the full table is in [MODERATION.md](MODERATION.md) §5). Freshly made test accounts will hit them
> sooner. That's expected.

**1. Blocking.** As `tester_b`, open `tester_c`'s profile → **Block**. Read the explanation → **Yes, block**. The
page now says "You blocked @tester_c" with an **Unblock** button.
- In `tester_c`'s window, open `tester_b`'s profile: "Nobody is called @tester_b". Nothing says they were blocked.
- `tester_c` can't see `tester_b`'s posts or comments anywhere, and `tester_b` can't see theirs.
- If they had a one-to-one chat, it now says the account isn't available, and nothing can be sent either way.
- As `tester_b`: **Settings → Blocked accounts** lists `tester_c`. **Unblock** brings everything back (except
  follows, which the block removed).

**2. Reporting.** As `tester_b`, under one of `tester_c`'s posts click **Report**. Try **Send report** without a
reason: it asks you to choose one. Pick **Spam or scam**, write a sentence, **Send report**: "Thanks, your report was
sent". Also report a comment and `tester_c`'s profile (the **Report** button under their profile header). Your own
posts have no Report button. **Settings → Account standing** (or `#/standing`) lists your three reports as "Waiting
for review".

**3. Moderating.** As `tester_one`: **Moderation**. The three reports are listed. Open the post report: you see the
post as it was reported and as it is now. Click **Remove post**, write a reason, confirm. It says "Removed by a
moderator". Check:
- The post is gone from Home, Explore and `tester_c`'s profile, for everyone.
- `tester_b`'s **Account standing** now shows that report as "Action taken" (no moderator name).
- **Moderation → History** shows the removal.
- If the post had a photo, **Storage → post-media** no longer has the file.

**4. Suspension and appeal.** Still as `tester_one`: **Moderation → Members** → look up `tester_c` → **Suspend
@tester_c**, 1 day, with a reason. In `tester_c`'s window, reload: a banner says the account is suspended, with a link.
Posting, liking, following and messaging are refused. Their profile is hidden from others. Follow the link: the
reason is shown. Click **Appeal this decision**, write why, **Send appeal**. As `tester_one`: **Moderation →
Appeals** → **Grant appeal** with a note. `tester_c` is back to normal after a reload and sees your note on their
standing page. Appealing the same decision twice isn't possible.

**5. Team roles.** As `tester_one`: **Moderation → Team** → add `tester_b` as **Moderator**. In `tester_b`'s window,
reload: the **Moderation** link appears. Look up `tester_one` as `tester_b`: "Only an admin can act on moderators",
and there's no Ban button anywhere (moderators can't ban). Remove `tester_b` from the team afterwards.

**6. Privacy settings.** As `tester_b`: **Settings → Privacy**.
- Untick **Show my profile and posts to people who aren't signed in**. Open `#/u/tester_b` in a signed-out window:
  "Nobody is called @tester_b". Tick it again.
- Untick **Show who I follow and who follows me**. As `tester_c`, `tester_b`'s profile shows the counts without links,
  and "keeps their follow lists private".
- Choose **Who can message me → Nobody**. As `tester_c`, press **Message** on `tester_b`'s profile: "This member isn't
  accepting messages from you." Chats you already had keep working.

**7. Deleting a message.** In any chat, your own messages have a small **Delete**. Click it, confirm: it disappears,
and after a reload it's gone for the other person too. Other people's messages have no Delete.

**8. Account deletion text.** **Settings → Delete account** now lists exactly what is deleted (posts, comments,
messages, uploaded files…) and what is kept (reports you sent, without your name; the moderation history). Details:
[MODERATION.md](MODERATION.md) §7.

### B6b. Search, rules and privacy (Stages 8 and 11)

After `npx supabase db push` (it adds the search migration):

1. Post something with a hashtag, e.g. "Testing search #firstpost". Click **#firstpost** in the post: Explore opens
   with your post under **Posts**.
2. Search for part of a username (e.g. `tester`): matching people appear, exact usernames first.
3. Search for two words from different posts: only posts containing **both** appear. Press **F5**: the same results.
4. Block someone, then search their username: they don't appear. Unblock.
5. Open **Rules** and **Privacy** from the footer. If you set `VITE_CONTACT`, its link opens your email app or page.

### B6c. Private accounts, message banners, read receipts and dark mode

After `npx supabase db push --remote` (it adds `20261212120000_private_accounts_receipts.sql`). Use two accounts, A and B,
in two browsers (or one normal and one private window).

1. As B: **Settings → Privacy → Private account** on. As A: open B's profile. You see the name and a **Private** badge,
   but "This account is private" instead of posts. Press **Follow**: it turns into **Requested**.
2. As B: **Notifications** shows **Follow requests (1)**. Press **Accept**. As A: refresh B's profile; the posts appear
   and A gets "accepted your follow request".
3. As A: search part of B's name on Explore: B shows, marked "private account" and "you follow them", at the top.
4. As B: send A a message while A is on another page. A sees a banner drop down at the top with the text, and a number
   on **Messages**, but **nothing new on Notifications**. Clicking the banner opens the chat.
5. As A: reply. Under the reply it says **Sent**; once B opens the chat it changes to **Seen** within about 8 seconds.
   As B: turn **Read receipts** off: A sees only **Sent** from then on.
6. **Comment hearts:** on any post, press the heart next to a comment (yours or someone else's): it turns pink with a count. The comment's author gets "liked your comment". Press it again to take it back.
7. **Settings → Display → Appearance**: try **Dark**, **Light** and **Same as this device**. Refresh: the choice stays.

### B7. After publishing: checking the live site (about 30 minutes)

Do this on `https://<your-github-name>.github.io/socialite/` after the first deploy, and a shorter version after
each release. Use two browsers (or a normal and a private window) and, if you can, your phone.

1. **It's the right build.** The footer says the expected version. **Settings → Connection** says **Connected**.
   There is no yellow "Not connected" notice. (If there is, the GitHub *variables* are missing or misspelled: fix
   them, then re-run the workflow.)
2. **Addresses survive a refresh.** Open Explore, a profile and a post, press **F5** on each, and paste a post link
   into the other browser. Each one opens the same page, never a GitHub 404.
3. **Browsing as a guest** (private window): Home → Everyone, Explore, a profile, a post. Pressing Like asks you to
   create an account.
4. **Sign up for real.** Create your own account. The Turnstile check must appear and pass. (If it says the check
   could not load, Turnstile's hostname list is missing `<your-github-name>.github.io`.) **Save the recovery key.**
5. **Make yourself admin** (README → Create an administrator). Reload: **Moderation** appears.
6. **A second account** in the other browser. Try your own username first: it must say *taken*.
7. **Restore on another device.** On your phone, **Account → Restore account** with your key. You're signed in.
8. **The core loop:** follow each other; post text; post a **photo** (check it shows for the other account too);
   post a **short video**; like, comment, reply, repost, quote. Counts update.
9. **Messages:** a private chat (the reply appears **live** in the other browser without refreshing), then a group
   with both accounts. Check the Notifications badge counts up live.
10. **Safety:** report a post from the second account; as admin, open **Moderation**, remove it, and check it's gone
    for everyone. Block and unblock. Try the second account at `#/moderation`: "This page is for moderators".
11. **Phone layout:** on your phone, go through Home, a profile, a post, Messages and Settings. Nothing should need
    sideways scrolling, and the bottom tab bar should be usable.
12. **Delete the second account** (Settings → Delete account). Its posts and messages disappear; its photo files are
    gone from **Storage** in the Supabase dashboard.
13. **Search:** search for your username and a word from one of your posts; click a #hashtag.
14. **Backups:** GitHub → **Actions → Weekly database backup → Run workflow** (after adding the two secrets, README →
    Backups). It goes green and leaves a `socialite-db-<date>` file.
15. **Supabase health:** **Advisors → Security Advisor** (no errors), **Logs → Edge Functions** (no errors during
    the steps above), **Usage** (tiny numbers).

If any step fails, note the step number, the exact message, and the browser's console (F12 → Console), and send
them to me before inviting people.

### If something goes wrong

| What you see | Likely cause |
|---|---|
| "Supabase did not accept the sign-in: … provider is disabled" | Step 2: Web3 Wallet / Ethereum is not switched on. |
| "Supabase did not accept the sign-in: … URI / domain …" | Step 3: the address in the browser bar isn't in **Redirect URLs** (check `localhost` vs `127.0.0.1`, and the port). On the published site, **Redirect URLs** needs both `https://<name>.github.io/socialite/**` and the bare `https://<name>.github.io/`: Supabase checks the bare address for every sign-in from a real website. |
| "Sign-ups are switched off: the bot check is not configured" | `TURNSTILE_SECRET_KEY` was not set for the functions (step 5). |
| "This website address is not allowed to use the SociaLite server" | `ALLOWED_ORIGINS` is missing your address (step 5). |
| "Something went wrong on the server" on Create Account | The functions aren't deployed, or `db push` wasn't run. Check **Edge Functions → Logs** in the dashboard. |
| "The 'are you human' check could not load" | A content blocker is blocking `challenges.cloudflare.com`. |
| Home, Explore or profiles say "Could not load this" | The Stage 4 migration wasn't applied. Run `npx supabase db push` (B3). |
| "You're doing that too often" | A spam limit (e.g. 30 posts or 100 follows an hour; lower for accounts under a day old, see MODERATION.md §5). Wait, or use another account. |
| "Too many accounts were created from this internet connection today" | The sign-up limit: 3 a day per network address. Wait a day, or delete the old test accounts' rows from **SQL Editor**: `delete from private.signup_log;` |
| No **Moderation** link after the SQL in B6 | Reload the page. If it's still missing, the SQL said "0 rows": check the username's spelling (lowercase, no @). |
| A photo or video won't upload | The `post-media` bucket comes from the Stage 5–6 migration. Check **Storage** lists it. If it says "not allowed", sign out and back in. |
| "A photo or video did not finish uploading" when publishing | The database couldn't see the uploaded file in Storage. See ARCHITECTURE.md §12 ("Unverified"), and tell me the exact message. |
| Messages page says "Could not load this" | The Stage 7/9 migration wasn't applied. Run `npx supabase db push` (B5). |
| Messages only appear after a refresh, or a yellow "Live updates aren't connected" note | Check **Database → Publications → supabase_realtime** lists `messages` and `notifications`. A browser extension blocking WebSockets also causes this. The site still checks every 20 seconds. |
| A header image won't upload | The `headers` storage bucket comes from the Stage 4 migration. Check **Storage** lists it. |
