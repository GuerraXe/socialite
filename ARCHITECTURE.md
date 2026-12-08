# SociaLite — Architecture & Plan

Status: **approved** (2026-12-06). **All stages built** (1–11, as of 2026-12-08): site foundation, identity, profiles,
posts/follows/feed, media, likes/comments/reposts, notifications, search, messages and group chats,
moderation/privacy/abuse prevention, and launch hardening. What remains is running it on a live Supabase project
(TESTING-ACCOUNTS.md Part B). See README.md, and sections 10–16 for what was added beyond this plan (§15: release
preparation, §16: search and launch hardening).
Researched against official Supabase and GitHub docs on 2026-12-06 (sources at the end).

---

## 0. The short version

| Piece | Choice | Why |
|---|---|---|
| Website (frontend) | **React + TypeScript + Vite**, hosted on **GitHub Pages** | Builds to plain static files, which is all GitHub Pages can serve. It's also the best-documented pairing with Supabase. |
| Database | **Supabase Postgres** | Real relational database. **Row Level Security (RLS)** rules decide who may read or write each row. |
| Files (pictures, videos) | **Supabase Storage** | Upload straight from the browser, with the same kind of access rules. |
| Live updates (messages, notifications) | **Supabase Realtime** | Pushes new rows to open browser tabs. |
| Sign-in | **Supabase Auth, "Sign in with Web3 (Ethereum)" provider**, with a key that SociaLite makes in the browser | No email or password. Supabase stores only a *public* address, so it holds **no secret at all**. Section 3 explains this. |
| The few trusted server jobs | **Supabase Edge Functions** | Profile creation with a bot check, account deletion. These are the only places the secret key is used. |
| Bot protection | **Cloudflare Turnstile** (free) | Officially supported by Supabase. |

The browser talks to Supabase directly. No server of your own is needed.

### Brand
- **Logo:** the owner's hand-drawn mark: a hot-pink square with two white figures, and "SociaLite" in pink handwriting underneath. It's used as-is in the site header, the browser tab icon (the square mark alone) and link previews. It should be saved as `brand/logo.png`, and ideally also as a version with a transparent background.
- **Main colour:** the logo's hot pink, roughly `#FF0A78`. The exact value will be sampled from the file. Pink goes on buttons, links and highlights. The rest of the page stays plain white with dark text, which fits the simple early-web feel. Every text and button colour will be checked for readability (contrast).
- The site's own text uses a normal readable font. The handwriting appears only in the logo.

---

## 1. System architecture

```
                         ┌───────────────────────────────┐
  Visitor's browser      │  GitHub Pages                 │
  ───────────────────    │  (static HTML/JS/CSS only)    │
  SociaLite React app ◄──┤  built by GitHub Actions      │
        │                └───────────────────────────────┘
        │  HTTPS, using the PUBLISHABLE key (safe to be public)
        ▼
  ┌──────────────────────────── Supabase project ─────────────────────────────┐
  │                                                                           │
  │  Auth ──────── issues a login token (JWT) after a Web3 signature check    │
  │                                                                           │
  │  Data API ──── turns requests into SQL ──► Postgres                       │
  │                                             └─ RLS rules on every table   │
  │                                                                           │
  │  Storage ───── avatars / post media / message media (with access rules)   │
  │                                                                           │
  │  Realtime ──── pushes new messages + notifications (respects RLS)         │
  │                                                                           │
  │  Edge Functions (server code; the only place the SECRET key exists)       │
  │     • create-profile   (checks Turnstile, claims the username)            │
  │     • delete-account   (removes the auth user + their files)              │
  └───────────────────────────────────────────────────────────────────────────┘
```

### Why there is no "backend server"
In this setup the database protects itself. Every table has RLS rules such as "a user may only insert a post where `author_id` is their own id". The browser can call the database directly, and a tampered browser still can't break those rules. That leaves only a few jobs that need real server code, and those go in Edge Functions.

---

## 2. How the parts communicate

1. **Loading the site.** The browser downloads the static app from `https://<your-github-name>.github.io/socialite/`.
2. **Reading public content** (no account needed). The app uses the **publishable key** (`sb_publishable_…`). Supabase's docs say this key is safe to put in a web page. Requests run as the `anon` database role, and RLS lets `anon` read public profiles, posts, comments and follows. It never lets `anon` read messages, notifications, blocks or reports.
3. **Signed-in actions.** After sign-in, `supabase-js` attaches the user's login token to every request. Postgres runs as the `authenticated` role, and `auth.uid()` inside RLS rules is that user's id.
4. **Uploads.** The browser uploads straight to Storage. Storage rules only allow writing inside a folder named after your own user id (for example `post-media/<your-id>/…`). Each bucket also has a size limit and an allowed-file-type list.
5. **Live updates.** The browser subscribes to Realtime "Postgres Changes" on `messages` and `notifications`. Realtime checks RLS before delivering each row, so you only receive your own rows.
6. **Edge Functions.** The browser calls `supabase.functions.invoke('create-profile', …)` and sends its login token along. The function checks who the caller is, does the privileged work with the **secret key** (`sb_secret_…`), and returns the result. That key exists only in Supabase's function settings. It never appears in the website code or in GitHub.

---

## 3. The no-email, no-password identity system

### 3.1 What the research found (and what I rejected)

| Option | Verdict |
|---|---|
| **Supabase Anonymous sign-in** | ❌ Supabase's docs say an anonymous user "loses access to their account when they sign out, clear browsing data, or use another device". There is no way to recover it. |
| **Passkeys** (Face ID / Windows Hello) | ❌ Supabase added these in May 2026 as an *experimental beta*. The docs say "Registering a passkey requires an existing, confirmed, non-anonymous user", meaning an email or phone is required first. That breaks your no-email rule. |
| **Hidden fake email + random password** | ❌ Supabase rejects reserved/test email domains, so this would depend on undocumented behaviour. It's a workaround, not a supported design. |
| **Homemade "recovery key hash" table + custom login tokens** | ❌ This is exactly the homemade authentication you asked me to avoid. |
| **Supabase "Sign in with Web3" (Ethereum / SIWE, EIP-4361)** with a key generated in the browser | ✅ **Chosen.** It's an officially supported Supabase Auth provider. Supabase's JS reference documents the exact form we need: `signInWithWeb3({ chain: 'ethereum', message, signature })`. Supabase checks the signature itself. |

### 3.2 How it works, in plain words

This uses the *signature technology* of Ethereum, not the blockchain. **There is no cryptocurrency, no wallet app, no money and no blockchain transaction.** The user never sees the word "Ethereum". It is simply a standard, audited way to prove "I hold this secret key" without ever sending the key.

**Creating an account**
1. The user types a username (plus an optional display name and bio) and passes the invisible Turnstile check.
2. The browser generates a **recovery phrase**: 24 random words (BIP-39 standard, 256 bits of randomness). It uses `viem`, a widely used, audited library, and the browser's secure random generator.
3. From that phrase the browser derives a key pair. The **private key never leaves the browser.**
4. The browser builds a short standard "Sign in to SociaLite" message with the current time and the site address, then signs it with the private key.
5. It sends the *message + signature* to Supabase Auth. Supabase checks the signature, the timestamp (it must be under 10 minutes old) and that the site address is on your allowed list. It then creates the user, stores only the **public address**, and returns a session.
6. The browser calls the `create-profile` Edge Function. It re-checks Turnstile, checks the username is valid and free, and creates the profile.
7. **"Save your recovery key" screen.** The user must either download a recovery file (`socialite-recovery-<username>.txt`) or tick "I have written down these 24 words" before continuing. The screen explains clearly that **if this is lost and you are signed out everywhere, nobody, not even the site owner, can recover the account.**

**Staying signed in**
`supabase-js` saves the session (an access token that renews automatically, plus a refresh token) in the browser's local storage. The user stays signed in on that device until they press "Sign out" or clear their browser data. **By default the recovery phrase itself is *not* kept on the device.** It only needs to exist on paper or in the saved file.

**Restoring on another device**
Choose "Restore account", then paste the 24 words or open the recovery file. The browser derives the same key pair, signs a fresh message, and Supabase recognises the same public address and signs the user into the same account.

### 3.3 Why this meets "genuinely secure"
- **The database holds no recovery secret, not even a hashed one.** It holds only a public address, which is useless to an attacker. A full database leak would not let anyone sign in as anyone.
- 256 bits of randomness can't be guessed.
- Signing and checking use documented standards (BIP-39, EIP-4361) and code from Supabase and an audited library. I write no cryptography myself.
- Each sign-in message has a timestamp and a site address, so a captured signature can't be reused later or on another site.

### 3.4 Honest trade-offs
- **Lose the phrase and every signed-in device = account lost forever.** This is the unavoidable price of "no email". To soften it, the app will nag gently once, after a week, if the user has never confirmed saving the phrase, and Settings will have a **"Show my recovery key again"** option. That option needs the phrase to still be on the device, so it's offered as an opt-in "keep a copy on this device" setting that is **off by default**. I'll explain the trade-off on screen.
- **Anyone who gets the phrase owns the account.** The recovery file is plain text, so treat it like a house key.
- **Rotating to a new key** isn't covered by the docs for Web3 users. For v1, the answer to "my phrase leaked" is: sign in, use *Delete account*, then start over. I'll look into a proper rotation flow after launch.
- I'll confirm one detail when building Stage 2: the docs don't say how the `is_anonymous` flag is set for Web3 users. Our rules won't depend on that flag either way.

---

## 4. Security risks and how they're handled

| Risk | What could happen | How it's handled |
|---|---|---|
| **Secret key leak** | Full database access | Only the publishable key is in the website. The secret key exists only in Edge Function settings. A pre-commit check and a CI check fail the build if `sb_secret_` or `service_role` appears in the code. |
| **Missing RLS on a table** | Anyone reads or edits it | RLS is turned on in the same migration that creates each table. An automated test lists every table without RLS and fails if any exist. Supabase's dashboard Security Advisor also flags this. |
| **Someone edits another user's data** | Fake posts, deleted posts | Every insert, update and delete rule checks `auth.uid()`. Counters and notifications are written by database triggers, never by the browser. |
| **Cross-site scripting (XSS)**: posted text runs as code and steals the session | Account takeover | React escapes all text by default. Raw HTML is never rendered: posts are plain text, with links turned into links safely. A strict Content-Security-Policy `<meta>` tag allows scripts only from our own site, Supabase and Turnstile. This matters extra because sessions live in local storage. |
| **Bot sign-ups and spam** | Flooding | Turnstile is checked in `create-profile`, and you can't post without a profile. Supabase's per-IP Web3 sign-in rate limit applies. Database triggers cap posts, comments, messages and follows per user per hour. A job removes auth users who never finished creating a profile. |
| **Harmful uploads** | Huge files, wrong types, hidden location data | Bucket size limits and type allow-lists (jpeg/png/webp/gif, mp4/webm). Images are re-encoded in the browser, which **removes GPS/EXIF data** and shrinks them. Video metadata *can't* easily be stripped in the browser, so the upload screen warns about this. |
| **Harassment** | Unwanted contact | Blocking hides each person from the other in both directions and prevents follows, comments, replies and messages, all enforced in RLS. Reports go to a moderation queue. |
| **Abusive content** | Illegal or harmful posts | Reports, admin removal, and account suspension (a `suspended_at` field checked by RLS). You'll need a short Terms/Rules page and a contact method, covered in Stage 11. |
| **Private messages** | Read by others | RLS allows only conversation members. **Note:** messages are *not* end-to-end encrypted, so the database owner (you) could technically read them. The app will say this plainly, and end-to-end encryption could be a later project. |
| **Usernames that impersonate others** | Confusion | Usernames are lowercase `a–z 0–9 _`, 3–20 characters and case-insensitively unique, which blocks look-alike letters. A reserved list (`admin`, `support`, `socialite`, …) can't be claimed. |
| **Lost data** | Free plan has **no automatic backups** | A scheduled GitHub Action dumps the database weekly to a private place (Stage 11). Its database password is stored as a GitHub *secret*, never in code. |
| **Free project pauses** | The site goes offline after 7 days with no activity | Real use keeps it awake. Otherwise you can resume it from the dashboard. |

---

## 5. Database design

All tables live in Postgres with RLS on. `uuid` ids; times are `timestamptz`.

```
auth.users (managed by Supabase)
   │ 1:1
profiles ─┬─< posts ─┬─< post_media
          │          ├─< likes >── profiles
          │          ├─< comments >── profiles
          │          └── repost_of_id ──► posts   (a repost is a post pointing at another)
          ├─< follows >── profiles      (follower → followee)
          ├─< blocks  >── profiles      (blocker → blocked)
          ├─< notifications (recipient, actor, type, links to post/comment/conversation)
          ├─< reports  (reporter → target post/comment/profile/message)
          └─< conversation_members >── conversations ─< messages
```

### Tables

**profiles**: one per user
- `id` uuid PK → `auth.users.id` (cascade delete)
- `username` citext UNIQUE, check `^[a-z0-9_]{3,20}$`
- `display_name` text ≤ 50, `bio` text ≤ 300, `avatar_path` text
- `created_at`, `suspended_at` (null = active), `recovery_confirmed_at`
- `post_count`, `follower_count`, `following_count` (kept up to date by triggers)
- Readable by everyone. Users may update their own profile, but not the counters or `suspended_at`.

**reserved_usernames**: `username` PK. Not readable by the public.

**admins**: `user_id` PK. Used by moderation rules. You add yourself once from the dashboard.

**posts**
- `id`, `author_id` → profiles, `body` text ≤ 5,000 (may be empty if it has media or is a pure repost)
- `repost_of_id` → posts, nullable (a Tumblr-style repost with an optional comment)
- `created_at`, `edited_at`, `deleted_at` (soft delete keeps reposts from breaking)
- `like_count`, `comment_count`, `repost_count` (triggers)
- `search` tsvector, generated from `body`, with a GIN index for search
- Index `(author_id, created_at desc)` for profiles and the feed
- Readable by everyone unless deleted, the author is suspended, or the reader and author have blocked each other.

**post_media**: `id`, `post_id`, `owner_id`, `storage_path`, `kind` (image|video), `width`, `height`, `bytes`, `position` (0–3). Up to 4 images or 1 video per post.

**likes**: PK (`user_id`, `post_id`), `created_at`.

**comments**: `id`, `post_id`, `author_id`, `body` ≤ 2,000, `created_at`, `deleted_at`. Flat, oldest first, like old forums.

**follows**: PK (`follower_id`, `followee_id`), check that they're different, `created_at`.

**blocks**: PK (`blocker_id`, `blocked_id`). Visible only to the blocker. A helper function `is_blocked_either_way(a, b)` is used inside other rules.

**conversations**: `id`, `is_group`, `title` (groups only), `created_by`, `created_at`, `last_message_at`.

**conversation_members**: PK (`conversation_id`, `user_id`), `role` (owner|member), `joined_at`, `last_read_at`. Group cap: 50 members.

**messages**: `id`, `conversation_id`, `sender_id`, `body` ≤ 4,000, `media_path`, `created_at`, `deleted_at`. Visible only to members. A one-to-one chat can't be created with someone who blocked you.

**notifications**: `id`, `recipient_id`, `actor_id`, `type` (follow|like|comment|repost|mention|message), `post_id`, `comment_id`, `conversation_id`, `created_at`, `read_at`. **Written only by triggers.** The recipient can read it and mark it read. No notification is sent if a block exists.

**reports**: `id`, `reporter_id`, `target_type` (post|comment|profile|message), `target_id`, `reason` (spam|harassment|illegal|other), `details`, `status` (open|actioned|dismissed), `created_at`, `resolved_by`, `resolved_at`. Reporters see their own reports. Admins see all.

**moderation_log**: who did what, when and why (admin-only).

### Key queries
- **Home feed** (chronological): a database function `home_feed(before_time, before_id, limit)` returns posts and reposts from people you follow plus yourself, newest first, minus blocked authors. It uses "load older" paging by `(created_at, id)`, which stays fast at any size. There is no ranking anywhere.
- **Profile page**: that user's posts, newest first.
- **Search**: users by username/display name (trigram index, so typos work), and posts by full-text search. Results are sorted by date, not by "relevance boosting".

### Storage buckets
| Bucket | Public? | Limit | Rule |
|---|---|---|---|
| `avatars` | yes | 2 MB, images | write only to `avatars/<your-id>/…` |
| `post-media` | yes | images 5 MB · video 45 MB | write only to your folder |
| `message-media` | **no** (temporary signed links) | 10 MB, images | readable only by conversation members |

---

## 6. Costs and free-tier limits

**Today: $0/month.** GitHub Pages is free for public repositories, and the Supabase Free plan is free. A custom domain such as `socialite.example` is optional, at about $10–15/year.

### Supabase Free plan (from supabase.com/pricing, 2026-12-06)
| Resource | Free limit | What it means for SociaLite |
|---|---|---|
| Database | 500 MB | Text is tiny. Roughly 1 million posts or more fit. Not the bottleneck. |
| File storage | **1 GB** | **The real bottleneck.** About 5,000 compressed photos (~200 KB each), or only ~20–40 videos. |
| Egress (data downloaded) | **5 GB/month** + 5 GB cached | About 25,000 photo views a month, or about 100 full video views. **Video is the thing that will push you to pay.** |
| Monthly active users | 50,000 | Plenty. |
| Realtime | 200 people connected at once, 2 M messages/month | Fine for a small community. |
| Edge Function calls | 500,000/month | Plenty. |
| Max single upload | 50 MB | Hard cap on video size. We'll use 45 MB. |
| Image resizing service | Not included | We resize in the browser before upload instead. |
| Backups | **None** | We add our own weekly backup. |
| Inactivity | Pauses after 1 week idle | Resume from the dashboard. |
| Projects | 2 active | One for **testing**, one for the **live site**. |

### When you outgrow it: Supabase Pro, $25/month
That includes 8 GB of database, 100 GB of storage, 250 GB egress, 7-day daily backups and no pausing. Beyond that: storage $0.0213/GB, egress $0.09/GB, database disk $0.125/GB. **Spend caps are on by default**, so you won't get a surprise bill. The site would hit limits rather than charge you.

### GitHub Pages limits
1 GB site size and about 100 GB/month bandwidth (a soft limit). Our app is only a few MB, and all photos and videos come from Supabase, so these won't matter. GitHub Pages isn't meant for commercial or SaaS use. A free, non-commercial community site is fine.

**Recommendation:** launch with **video turned on but capped** (45 MB). Watch the Usage page monthly, and move to Pro, or switch video off, if egress gets near 5 GB.

---

## 7. GitHub Pages deployment

1. The code lives in a **public** GitHub repo (`socialite`). Free GitHub Pages requires a public repo, which is fine because the code contains no secrets.
2. On every push to `main`, a **GitHub Actions** workflow runs: install → type-check → tests → `vite build` → upload `dist/` → GitHub's official `deploy-pages` action publishes it.
3. The Supabase **project URL** and **publishable key** go into the build as repo *variables* (`VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`). These are public by design. The **secret key is never given to GitHub**, except for the backup job's database password, which is stored as an encrypted GitHub *secret*.
4. **Page links:** GitHub Pages can't route `/u/alice` to the app, so links use the **hash style**: `…github.io/socialite/#/u/alice`. It's slightly less pretty but 100% reliable, with no tricks.
5. **Database changes** are written as numbered SQL files under `supabase/migrations/`. They're applied to the *testing* project first and to the *live* project only after checking, using the Supabase CLI (`supabase db push`). This keeps the database changes saved in the code history.

### One-time setup you'll do (I'll walk you through each click when we get there)
1. Create a free **Supabase** account → create two projects: `socialite-dev` and `socialite-prod`.
2. In each: **Authentication → Providers →** turn on **Web3 Wallet (Ethereum)**. Turn **off** email sign-ups and anonymous sign-ins.
3. **Authentication → URL Configuration →** add your site address, plus `http://localhost:5173` for dev.
4. Create a free **Cloudflare** account → Turnstile → add a site → copy the *site key* (public) and *secret key* (goes into Supabase Edge Function settings only).
5. On **GitHub**: create the repo → Settings → Pages → Source: *GitHub Actions* → add the two repo variables.
6. On your PC: install **Node.js LTS** and the **Supabase CLI** (I'll give the exact commands).

---

## 8. Development stages

Each stage ends with something you can click on and test. I'll stop for your approval after each one.

| # | Stage | You'll be able to… |
|---|---|---|
| 0 | **Accounts & tools** | Have Supabase (dev + prod), Cloudflare Turnstile and GitHub set up, and Node + the Supabase CLI installed. |
| 1 | **Skeleton + deploy** | Visit a "Hello SociaLite" page on GitHub Pages that's deployed automatically. CSP and the secret-scanning check are in place from day one. |
| 2 | **Identity** | Create an account, save the recovery phrase/file, stay signed in, sign out, and restore on another browser. Bot check working. |
| 3 | **Profiles** | Edit display name, bio and avatar. View anyone's profile without an account. |
| 4 | **Posts, follows, home feed** | Write text posts, follow people, and see a chronological feed with "load older". |
| 5 | **Media** | Attach photos (auto-shrunk, location data removed) and short videos. |
| 6 | **Likes, comments, reposts** | Interact with posts. Counts are kept by the database. |
| 7 | **Notifications** | Get a live bell icon for follows, likes, comments, reposts and mentions. |
| 8 | **Search** | Find users and posts. |
| 9 | **Messages & group chats** | Have live private conversations, with photo attachments and unread markers. |
| 10 | **Blocking, reporting, moderation** | Block and report. You get an admin page with a report queue, removal and suspension. |
| 11 | **Launch hardening** | Get rules/terms pages, weekly backups, spam limits tuned, an RLS test suite, a security review, the Supabase Security Advisor clean, and the live (prod) project switched on. |

Testing throughout: automated tests for the app logic, plus SQL tests that sign in as different fake users and prove each RLS rule. For example, "Bob cannot read Alice and Carol's messages".

---

## 9. Decisions I'd like you to confirm

1. **The identity design in section 3** (24-word recovery phrase / file, Web3 signature sign-in, phrase *not* kept on the device by default).
2. **React + Vite + TypeScript** for the website.
3. **Hash-style links** (`#/u/alice`) on GitHub Pages.
4. **Video on, capped at 45 MB**, aware that video is what will eventually cost money.
5. **Messages are private but not end-to-end encrypted** (stated plainly to users).

---

## 10. Stage 2 implementation notes (2026-12-06)

These choices were made while building identity. None of them changes the approved design.

- **Sign-up order:** check the username → make the key in the browser → Web3 sign-in → `create-profile` (bot check
  plus the database function `admin_create_profile`) → optional picture → recovery-key screen. If the username is
  lost to someone else in the meantime, the same sign-in is reused with a new name. Nothing is orphaned.
- **Username rules, enforced in the database:** lowercase `a–z 0–9 _`, 3–20 characters, unique ignoring case
  (`citext` plus a unique index). Names are also unique by **look-alike skeleton** (0→o, 1/i→l, underscores
  dropped, rn→m, vv→w), so `a1ice` can't sit next to `alice`. Reserved names, and names starting with
  admin/official/moderator or containing "socialite", are refused.
- **Username changes:** through `change_username()` only (users have no write access to the column). One change per
  30 days, with the first change allowed any time. The old name is **held for its owner for 30 days**, and a deleted
  account's name is held for everyone for 30 days.
- **What users may write directly:** only `display_name`, `bio` and `avatar_path` on their own row (column-level
  GRANTs plus RLS). `avatar_path` must point inside their own `avatars/<id>/` folder (a CHECK constraint).
  Private columns (`recovery_confirmed_at`, `suspended_at`, …) are not readable by anyone except through
  `my_account()`.
- **Display names and bios** refuse invisible and direction-changing characters (zero-width spaces, RTL overrides),
  which are used to disguise names.
- **"Keep a copy on this device"** (off by default): the key is stored **encrypted** (AES-GCM, with a
  non-extractable browser key in IndexedDB), never as plain text. It's erased on sign-out and deletion.
- **Edge Functions** use `verify_jwt = false` and verify the caller themselves with `auth.getUser(token)`, because
  the gateway check doesn't work with the new publishable/signing keys. Sign-ups **fail closed** if the Turnstile
  secret is missing, and CORS allows only `ALLOWED_ORIGINS`.
- **Unknown recovery keys:** Supabase signs in any valid key, creating an empty auth user. The Restore page deletes
  that empty user straight away. The Account page also offers to remove an interrupted sign-up.
- **Testing:** the migration runs inside PGlite (real Postgres in WebAssembly) against `supabase/tests/supabase-stub.sql`,
  which copies Supabase's default grants, so a forgotten REVOKE fails the tests.
- **Not yet covered:** replacing a lost or leaked key (as planned in §3.4). A scheduled cleanup of abandoned sign-ups
  moves to Stage 11. Bucket size and file-type limits are enforced by Supabase Storage and can only be checked on a
  real project.

## 11. Stage 4 implementation notes (2026-12-06)

Migration `supabase/migrations/20261207120000_social.sql`. None of this changes the approved design.

- **Posts are text only** for now (photos and video are Stage 5). They're 1–5,000 characters, trimmed, with no hidden
  characters, the same rule as bios. `author_id` defaults to the caller and users have no right to set it. Only
  `body` is insertable (a column GRANT), so nobody can post as someone else or back-date a post.
- **Deleting** goes through `delete_post()`, which soft-deletes (`deleted_at`), as planned for reposts in Stage 6.
  Editing posts isn't offered.
- **Visibility:** the posts rule uses the profiles rule, so a suspended member's posts vanish with their profile.
  Blocking (Stage 10) will add to the same rule.
- **Feeds are database functions** (`home_feed`, `public_feed`, `profile_posts`, `followers_of`, `following_of`,
  `newest_members`, `popular_members`). They run with the *caller's* rights (security invoker), so every row still
  passes RLS. Paging is keyset ("older than this time and id"), so it is fast at any size and never repeats or
  skips. The website keeps the database's timestamp text exactly, because JavaScript dates would drop the
  microseconds. Pages hold 20; the database caps a page at 100.
- **Home** = people you follow **plus your own posts**. Guests see **Everyone** (all posts). Members can switch
  between the two (`#/?view=everyone`).
- **"Most followed"** on Explore is `order by follower_count desc`, the number shown on each row. Accounts with zero
  followers aren't listed. This is the only non-chronological list, and the page says how it's sorted.
- **Counters** (`post_count`, `follower_count`, `following_count`) are kept by triggers. Deleting an account
  cascades to its posts and follows and fixes everyone else's counts.
- **Spam limits** (triggers): 30 posts and 100 follows per member per hour.
- **Header images:** new optional `profiles.header_path` and a public `headers` bucket (3 MB, images). The rules
  are the same as avatars: write only into `headers/<your-id>/`. The browser crops to 3:1 (1500×500) and
  re-encodes, which strips location data. `delete-account` now also clears the headers folder.
- **Guests:** every page can be read signed out. Pressing **Follow**, or opening **Create Post**, shows a "create an
  account" prompt (or "finish signing up" for an interrupted sign-up) instead of acting.
- **Links in posts:** only absolute `http`/`https` addresses become links (`rel="noopener noreferrer nofollow ugc"`).
  `@username` links to that profile. Text is never rendered as HTML.

## 12. Stages 5–6 implementation notes (2026-12-06)

Migration `supabase/migrations/20261208120000_media_interactions.sql`. Built together from the owner's spec "Posts,
Images, and Social Interactions". None of this changes the approved design. Two small additions are marked ➕.

- **One way to post.** Posts are now written only through `create_post(body, media, quote_of)` (and `repost()`). Direct
  inserts were switched off. The function checks everything in one step, so a half-made post can't exist.
- **Photos.** The browser checks each file's **first bytes** (not its name), then re-draws it on a canvas: at most
  1600 px on the long side, WebP (JPEG where WebP isn't available), usually 150–600 KB. Re-drawing **removes all
  hidden data, including GPS location**, and turns photos upright. Animated GIFs become a still picture. The
  `post-media` bucket accepts only WebP/JPEG photos and MP4/WebM video, so PNG/GIF/SVG files are never stored.
- **Video** is uploaded as chosen, because browsers can't re-encode it. It must be MP4 or WebM, at most 45 MB and
  60 seconds, and the browser must be able to play it. The composer warns that a video **keeps its recorded
  location**. iPhone `.mov` and HEIC files are refused with how to fix them.
- **Storage-cost limits:** 4 photos or 1 video per post (never both); per member per 24 hours, 60 photos and
  **3 videos**. Deleting a post doesn't give the allowance back.
- **The database double-checks uploads.** `create_post` reads each file's real type and size from Storage
  (`storage.objects.metadata`), requires it to be in the caller's own folder, and refuses a file already used by
  another post. Each file gets a random 32-character name.
- **Upload progress:** `supabase-js` can't report progress, so the site sends the same documented Storage request with
  `XMLHttpRequest` (`src/lib/media/upload.ts`), using the member's own login token. Uploads start only on **Publish**,
  so an abandoned draft uses no storage. A failed file can be retried (only it is re-sent) or removed. Uploads can be
  cancelled. Files that never make it into a post are deleted when the writer leaves the page.
- **Deleting a post** returns its file paths, and the site removes the files. SQL can't delete Storage files.
  `delete-account` now clears the member's `post-media` folder too.
- **Editing:** authors can change the words of their own posts (marked "edited"); photos stay as they are. A post
  always keeps words or media.
- **Likes:** one per member per post, counted by a trigger. Limit: 300 an hour.
- **Comments and replies:** ➕ replies are one level deep, like Instagram. A reply to a reply joins the same thread,
  starting with `@name`. Comments are oldest first, like a forum. Authors can edit (marked "edited") and delete their
  own comments. Deleting a comment removes its replies, after asking. Limit: 60 an hour.
- **Reposts** (Tumblr style) appear in followers' Home feeds and on the reposter's profile, with "… reposted" shown.
  Reposting a repost reposts the original. A post can be reposted once per member, and undone. **Quotes** add your own
  words (or photos) above a small copy of the original. If the original is deleted, plain reposts disappear and quotes
  say "no longer available". "N posts" on a profile counts only what a member wrote, not plain reposts.
- **Single post pages and share links:** ➕ `#/p/<id>` shows one post and its comments to anyone. **Link** copies that
  address; if the browser blocks copying, it shows the address to copy by hand. Link previews (pictures in chat apps)
  aren't possible on GitHub Pages, which only serves static files.
- **Unverified until a real project is used:** (1) that `create_post`, running as the `postgres` role, can read
  `storage.objects` (Supabase's SQL editor runs as the same role and sees every file, so this is expected to work);
  (2) the Storage size/type error wording, which `upload.ts` turns into plain words; (3) real photo shrinking and
  video checks, which need a real browser (tests replace them, because the test browser has no canvas or video).
- **Tests:** 48 new database tests on the real migrations, a check that the site's limits match the database's,
  unit tests for the media pipeline, and 39 click-through tests of every interaction. 398 tests in total.

## 13. Stages 7 and 9 implementation notes (2026-12-07)

Migration `supabase/migrations/20261209120000_messages_notifications.sql`. Built together from the owner's spec
"Messaging and Notifications", ahead of Stage 8 (search), which is still to do. None of this changes the approved
design. Additions and cuts are marked ➕ / ➖.

- **Who can see a conversation is decided only by the database.** Row rules on `conversations`,
  `conversation_members` and `messages` let only current members read them. Signed-out visitors have no access to
  these tables or to any messaging function, and no function a visitor can run touches them (a test checks this).
  The reading functions run with the caller's own rights, so a non-member simply gets nothing back.
- **Messages are written as the caller.** Members insert only `conversation_id` and `body`. The database sets the
  sender, id and time, and nobody can edit or delete a message or change a membership directly.
- ➕ **History privacy:** someone added to a group sees only messages from when they joined. Someone removed (or who
  leaves) loses access to the whole conversation at once.
- **Groups:** a name (1–80 characters), up to 50 members. ➕ Only the **owner** (the creator) can add, remove and
  rename. Anyone can leave. When the owner leaves or deletes their account, the longest-standing member becomes owner.
  An empty conversation is deleted with its messages. Group events ("Alice added Bob", "Bob left") are written by the
  database into the conversation as small grey lines.
- **One chat per pair:** starting a chat with someone you already talk to opens the existing one. A new one-to-one chat
  appears in the other person's inbox only once it has a message. Entry points: **Message** on a profile, and
  **New message** on the Messages page (by username; two or more people make a group).
- **Unread state:** each member's "read up to" time is private (other members can't see it; there are no read
  receipts). Opening a conversation, or replying, marks it read. The Messages badge counts conversations with unread
  messages.
- **Notifications are written only by triggers**: new follower, like, comment, reply (to the comment's author, and to
  the post's author once), repost, quote, new message, added to a group, removed from a group. Nobody is notified about
  their own actions. Unfollowing, unliking and undoing a repost take the notification back. ➕ New messages are combined
  into **one unread notification per conversation** ("3 new messages in …") so a chat doesn't flood the list. A
  notification about a deleted post or comment, a group you've left, or a suspended member disappears. Members can only
  read their own and mark them read (one, or all).
- ➖ **Mentions** (planned for Stage 7) aren't notified yet: the owner's spec didn't list them. ➖ **Photo attachments in
  messages** (planned for Stage 9) aren't built: the spec asked for text messages. Both are easy to add later; the
  `message-media` bucket was never created.
- **Live updates:** `messages` and `notifications` are added to Supabase Realtime ("Postgres Changes"). The site
  opens one channel per signed-in member. Realtime runs each new row through that member's row rules before sending
  it, so nobody receives another person's messages. When a live event arrives, the site fetches the new rows through
  the normal functions, so what's shown always passes the same rules. ➕ If the live connection is down, the site says
  so in the conversation and checks every 20 seconds instead, and also checks whenever the tab comes back into view.
- **Spam limits:** 30 messages a minute and 300 an hour, 20 new conversations an hour.
- **Not end-to-end encrypted**, as decided in §9. The Messages page and every conversation say so plainly. Nothing in
  the site claims otherwise (a test checks this).
- **Account deletion** cascades: a deleted member's messages, memberships and notifications go with their profile. The
  `delete-account` function didn't need to change.
- **Unverified until a real project is used:** live delivery itself (Realtime can't run in the test database). The
  tests prove the publication is set up and that the row rules Realtime applies show each row only to the right people.
- **Tests:** 44 database tests on the real migrations (outsiders, visitors, forged senders, group permissions, history
  privacy, every notification type, what Realtime would deliver, and that the site's text rules match the database's),
  and 33 click-through tests of every journey, including a second member acting at the same time. 475 tests in total.

## 14. Stage 10 implementation notes (2026-12-07)

Migration `supabase/migrations/20261210120000_moderation_privacy.sql`. Built from the owner's spec "Moderation,
Privacy, and Abuse Prevention". The operator's guide (roles, making yourself admin, limits, privacy, deletion) is
[docs/MODERATION.md](docs/MODERATION.md). Additions and cuts are marked ➕ / ➖.

- **Everything is enforced in the database; the website is never trusted.** Moderator tools are database functions
  that check the caller's role in a `staff` table themselves. The tables behind them (`staff`, `reports`,
  `moderation_actions`, `appeals`, `blocks`) have row-level security on and **no direct access at all**: they are
  reached only through those functions. The Moderation link and pages are hidden from members only for tidiness. Tests
  call every moderator function as a member and as a signed-out visitor and check each is refused.
- **Roles:** moderator (reports, remove/restore, clear profile details, suspend 1–365 days, appeals, history) and admin
  (also ban/unban, ban appeals, team). Nobody acts on themselves; moderators can't act on staff; admins can't act on
  admins. ➕ Admins are added only from the SQL editor, so the team can't lock the owner out.
- **Blocking reuses the profile visibility rule.** Since Stage 4, every post, comment, like and notification is shown
  only if its author's profile row is visible. The signed-in rule now also hides a profile across a block (either
  direction), so a block hides everything at once. Explicit checks were added where that isn't enough: reposts and
  quotes, replies, notifications, starting chats, adding to groups, and sending into an existing one-to-one chat. A
  group chat keeps working, but each person's blocked members' messages are hidden from them. Blocking removes follows
  both ways and the notifications between them. The blocked person isn't told.
- **Suspension** keeps using the Stage 2 `suspended_at` switch every rule already checks: suspended members are hidden
  and can't write anything. A **ban** is a suspension with no end. ➕ Suspensions end on their own: they're lifted
  whenever the member or staff next load the site, and an optional pg_cron job can lift them exactly on time.
- **Removal is restorable** (a moderator-removed post or comment is marked, not deleted), **except files**: a removed
  post's photos and video are erased from Storage, because a public file link can't be hidden. Storage rules let staff
  delete only files belonging to removed content.
- **Reports** keep a copy of the content when reported, so deleting it doesn't destroy the evidence. One open report
  per person per item; acting on an item closes all its open reports. Reporters see what happened to their reports
  (never moderator names or notes). ➖ **Messages can't be reported**, deliberately: moderators never see private
  messages, and no function gives them access. A member who is harassed in messages can block.
- **Appeals:** every suspension, ban and removal can be appealed once, from **Account standing** (`#/standing`).
  Granting reverses it. Members see every decision about them and the reason, never who decided.
- **History** is append-only (a trigger refuses any change except a link becoming empty after a deletion).
- **Privacy settings:** hide your profile from guests, hide your follow lists (counts stay public), and choose who
  can start chats with you (everyone, people you follow, nobody; existing chats unaffected).
- **Spam limits:** new accounts (first 24 hours) get lower limits; repeated identical posts, comments and messages, and
  text with too many links, are refused; uploads are capped per day in the Storage rules (including files that never
  become a post); sign-ups are limited to 3 a day per network address (kept only as a keyed hash for 2 days) and 100 an
  hour site-wide. The full table is in MODERATION.md §5. Honest limit: someone with many addresses can still get
  through slowly. Turnstile and these limits make abuse slow and costly, not impossible.
- ➕ Members can **delete their own messages** (for everyone). ➕ The Delete account panel now lists exactly what is
  deleted and what is kept (MODERATION.md §7).
- **Privacy audit test:** a test lists every column a signed-out visitor can read and every function they can call,
  and fails if anything new appears, so a future change can't quietly expose private data.
- **Setup after pulling:** `npx supabase db push`, redeploy `create-profile`, then add yourself as admin with the SQL in
  MODERATION.md §2.
- **Tests:** 55 database tests on the real migrations and 22 click-through tests (members, a moderator, an admin,
  guests, direct calls that skip the page), plus one more Edge Function test. 553 tests in total.

## 15. Release preparation (2026-12-07)

From the owner's spec "Final Testing and GitHub Pages Deployment". No design changes.

- **Real-browser check added:** `scripts/browser-check.mjs` drives the real pages in headless Chrome/Edge (desktop
  1280×800 and phone 390×844) against the in-memory test server (`e2e/harness.tsx`, never deployed): every page as a
  guest, member, moderator, admin and suspended member, and 15 journeys, flagging console errors, broken links and
  images, sideways scrolling and axe-core accessibility violations. It found and we fixed: post action buttons and
  the time link whose spoken names didn't include their visible text (WCAG 2.5.3), the notification "Mark read"
  button likewise, and tab bars wider than a phone screen (they now wrap).
- **Video fix:** the browser check records a real WebM clip with Chrome's own recorder (MediaRecorder) and posts it.
  That found a real bug: such files (made by browsers and some apps) don't store their length up front, the browser
  reports it as "Infinity", and `probeVideo` refused them ("This video's length couldn't be read"). It now asks the
  browser to jump past the end, which makes it work out the real length, and the 60-second rule still applies.
  4 unit tests cover it; 557 tests in total, 101 real-browser checks.
- **Production build checked** served under a `/socialite/` sub-path like GitHub Pages: every deep link loads and
  survives a refresh, unknown addresses show "Page not found", no console errors; the CSP includes the configured
  Supabase project only; the secret-key scan fails on a planted `sb_secret_` key.
- **Static checks:** all 125 security-definer database functions pin `search_path = ''`; signed-out visitors have
  no write grants (the privacy-audit test pins their reads); `npm audit` reports 0 vulnerabilities.
- `.vitest/` (test cache with local paths) and two stray empty files are git-ignored so they can't be published.
- **Not verifiable here:** a real Supabase project (no account linked on this machine and no Docker for a local
  one). Real sign-in, Storage, Realtime and the Edge Functions must be checked by hand: TESTING-ACCOUNTS.md B1–B7.

## 16. Stages 8 and 11: search and launch hardening (2026-12-08)

From the owner's request to "finish up the construction" so it's a real lightweight social network.

- **Search (Stage 8)**, migration `20261211120000_search.sql`: `search_members(query, limit)` matches usernames and
  display names containing the text (exact username, then username prefix, then display-name prefix, then the rest;
  ties by follower count; at most 50), with `pg_trgm` GIN indexes on `lower(username)` and `lower(display_name)`.
  `search_posts(query, before_time, before_id, limit)` is full-text search (`'simple'` config, so no
  English-only stemming) on an expression GIN index over `to_tsvector('simple', body)`; every word must match, each
  as a prefix (`search_query()` builds `'w1':* & 'w2':*` from up to 8 words, so user input never reaches tsquery
  syntax). Newest first with the usual keyset paging. **Both run with the caller's rights**, so blocks, suspensions,
  guest-hidden profiles and deleted posts are filtered by the existing row-level security; no new columns, so the
  privacy audit's column list is unchanged (its function list gains the three search functions). Deviation from §5:
  no stored `search` column on posts (an expression index needs no extra column grant).
- **Website:** one search box on Explore (`role="search"`), results at `#/explore?tab=search&q=…` (shareable,
  survive refresh); people (first 5, then "Show all") and posts (paged). `#hashtags` in post text are links to that
  search (`splitText` gained a `tag` piece; not inside addresses or after letters). The roadmap's "not built yet"
  notice is gone everywhere.
- **Launch hardening (Stage 11):** plain-words **Rules** (`#/rules`: rules matching the report reasons, minimum age
  13, what moderation does, appeals) and **Privacy** (`#/privacy`: what's public/private, processors, on-device data,
  deletion) pages, linked from the footer, the sidebar and sign-up. Optional public `VITE_CONTACT` (email or https
  only, anything else ignored). The sidebar's "Under construction" panel is replaced by "How it works" and
  "Community". **Weekly backup** workflow (`.github/workflows/backup.yml`): Supabase's documented `db dump` trio
  (roles, schema, data), a test restore into a throwaway local database on the runner, then gpg AES-256 symmetric
  encryption with the owner's `BACKUP_PASSPHRASE` secret before upload as a 90-day artifact (the dump contains DMs,
  and artifacts of a public repo are downloadable by any signed-in GitHub user). Uses the Session pooler URL
  because GitHub runners are IPv4-only. Skips with a warning until both secrets exist.
- Spam-limit tuning, the RLS test suite and the static security review were done in Stage 10 and §15. Still
  manual: the Supabase Security Advisor and switching on the live project (they need the owner's account).
- APP_VERSION 0.9.0 (1.0 once the live checks in TESTING-ACCOUNTS B7 pass). 583 tests, 109 real-browser checks (see §17 for later totals).

## 17. Private accounts, read receipts, message banners and dark mode (2026-12-08)

From the owner's request: Instagram-style search, public/private accounts, messages announced by a drop-down banner and
the Messages count (not Notifications), tidy Sent/Seen under chat bubbles, and dark mode. Choices confirmed by the
owner: accounts **start public**; search finds anyone, **people you follow first**; dark mode **follows the device
with a Settings override**; read receipts are a Settings switch (off hides yours and others').

- **Database**, migration `20261212120000_private_accounts_receipts.sql`: `profiles.is_private` (public column) and
  `profiles.read_receipts` (owner-only). `can_see_posts_of(author)` (security definer: public, own, or an accepted
  follower) is added to the posts policy, so likes, comments, media and notifications that join through posts follow
  automatically; follow lists of private accounts are hidden the same way. Direct inserts into `follows` are refused
  for private targets; `follow_member()` returns `following` or `requested`. `follow_requests` table (RLS: requester
  and target only) with `cancel_follow_request`, `answer_follow_request`, `my_follow_requests`; going public
  accepts all waiting requests; a block clears them. Private posts can't be reposted or quoted (trigger). New
  notification types `follow_request`, `follow_accepted`. `messages_after_insert` no longer writes notifications
  (old ones deleted); the live event carries the body for the banner. `conversation_read_marks(conv)` returns
  other members' `last_read_at` only when **both** sides have read receipts on. `search_members` gains
  `is_private` and `followed_by_me` and sorts followed accounts first.
- **Website:** Follow / Requested / Unfollow button; locked posts panel and **Private** badge; Follow requests panel
  on Notifications; Settings switches. `MessageBanner` (in the app shell) shows up to 3 banners for other people's
  text messages in chats that aren't open, auto-dismissed after 6 s. Chat bubbles hold only the words; time, Delete
  and **Sent / Seen** sit underneath (`bubble-col`, `bubble-meta`, `bubble-status`); read marks are re-checked on
  new messages and every 8 s. The chat's live region now wraps the list (axe flagged `<ol role="log">`).
- **Dark mode:** a second token palette in `tokens.css` under `prefers-color-scheme: dark` (unless
  `data-theme='light'`) and `data-theme='dark'`; `public/theme-boot.js` (a file, because the CSP forbids inline
  scripts) applies a saved choice before first paint. The contrast test checks every pair in both palettes and that
  the two dark blocks match.
- **Test setup:** `vite.config.ts` blanks the `VITE_*` settings for tests, so a real `.env.local` (with the
  Turnstile key) can't leak into them. The browser check pins the emulated device to light mode except in the
  dark-mode journey.
- 635 tests, 121 real-browser checks (axe-core clean in light and dark).

## Sources (official docs read 2026-12-06)
- Supabase Web3 sign-in guide: https://supabase.com/docs/guides/auth/auth-web3
- `signInWithWeb3` reference (message + signature form): https://supabase.com/docs/reference/javascript/auth-signinwithweb3
- Anonymous sign-ins (no recovery): https://supabase.com/docs/guides/auth/auth-anonymous
- Passkeys (beta; needs email/phone): https://supabase.com/docs/guides/auth/passkeys · https://supabase.com/changelog/46458-passkeys-for-supabase-auth-beta
- API keys (publishable vs secret): https://supabase.com/docs/guides/api/api-keys
- CAPTCHA: https://supabase.com/docs/guides/auth/auth-captcha
- Auth rate limits: https://supabase.com/docs/guides/auth/rate-limits
- Pricing: https://supabase.com/pricing
- Storage upload limits: https://supabase.com/docs/guides/storage/uploads/file-limits
- Backup and restore using the CLI (read 2026-12-08): https://supabase.com/docs/guides/platform/migrating-within-supabase/backup-restore
- Automated backups using GitHub Actions (read 2026-12-08): https://supabase.com/docs/guides/deployment/ci/backups
- Realtime limits: https://supabase.com/docs/guides/realtime/limits
- Reserved-domain email rejection (why the fake-email approach was dropped): https://github.com/supabase/auth/issues/2702
