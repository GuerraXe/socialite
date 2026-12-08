# SociaLite

**Social media, without the noise.**

SociaLite is a small, chronological, ad-free social network. Posts appear in the order they were written: no
ranking, no recommendations, no ads. People join with only a username (no email, no password) and keep a 24-word
recovery key to sign in on other devices.

## Try it

### 👉 **https://guerraxe.github.io/socialite/**

Nothing to install: it works in any modern browser, on a computer or a phone.

1. **Look around first.** You can read posts and profiles without an account.
2. **Join:** press **Sign in or join → Create account**, pick a username, and pass the quick "are you human" check.
   No email or password.
3. **Save your 24-word recovery key.** Copy it or download the file. It is the only way back into your account on
   another device or after clearing your browser. **Nobody can reset it for you.**
4. **Use it:** post text, photos or a short video; follow people; like, comment and heart comments; send private
   messages and group chats.
5. **Make it yours:** **Settings** has dark mode, larger text, a private account, read receipts and who can message
   you.

On another phone or computer, use **Sign in or join → Restore account** with your 24 words or the recovery file.
Read the [Rules](https://guerraxe.github.io/socialite/#/rules) and
[Privacy](https://guerraxe.github.io/socialite/#/privacy) pages before posting. You must be at least 13.
Messages are private but **not end-to-end encrypted**.

Everything below is for running your own copy or working on the code.

Version **0.9.0**. See [Known limitations](#known-limitations) and [ARCHITECTURE.md](ARCHITECTURE.md) for the
full design.

---

## Contents

1. [What it does](#what-it-does)
2. [Technology](#technology)
3. [Install and run it on your PC](#install-and-run-it-on-your-pc)
4. [Supabase setup](#supabase-setup)
5. [Environment variables](#environment-variables)
6. [Database setup and migrations](#database-setup-and-migrations)
7. [Create an administrator](#create-an-administrator)
8. [Publish on GitHub Pages](#publish-on-github-pages)
9. [Backups](#backups)
10. [Testing](#testing)
11. [Known limitations](#known-limitations)
12. [Operating costs](#operating-costs)
13. [Project layout](#project-layout)

---

## What it does

| Area | Features |
|---|---|
| **Accounts** | Join with a username only. Get a 24-word **recovery key** (copy or download a file). Stay signed in on a device; **restore** on another device with the key or the file. Bot check on sign-up (Cloudflare Turnstile). Delete your account (with a plain list of what is deleted and kept). |
| **Profiles** | Picture, header image, display name, bio, join date, counts, follower/following lists. Username change once per 30 days; look-alike and reserved names refused. |
| **Posts** | Text up to 5,000 characters (links and @names become links), **up to 4 photos or 1 video** (photos shrunk and location data removed in the browser). Edit and delete your own. Single post pages with a shareable link. |
| **Interactions** | Follow/unfollow (a **follow request** for private accounts), likes, comments with replies, **hearts on comments**, reposts and quotes. Counts kept by the database. |
| **Feeds** | Home (people you follow + you), Everyone, Explore (recent posts, new members, most followed). Strictly newest first. |
| **Search** | One box on Explore finds **people** (by username or display name; people you follow first, then exact names; private accounts show up, marked "private account") and **posts** containing every word typed, newest first. **#hashtags** in posts are links to their search. Results have their own address, so they survive a refresh and can be shared. Blocked, suspended and hidden members never appear. |
| **Messages** | Private one-to-one chats and group chats (up to 50), live delivery, unread counts on the Messages tab, a **drop-down banner** when a message arrives in a chat you don't have open, and **Sent / Seen** under your last message (read receipts can be turned off). **Private but not end-to-end encrypted** (the site says so). Delete your own messages. |
| **Notifications** | Follows, follow requests (Accept / Decline), likes (of posts and comments), comments, replies, reposts, quotes and group activity, arriving live. Messages are **not** listed here: they have their own count and banner. |
| **Safety** | **Block** and **report** (posts, comments, profiles). **Privacy settings**: **private account** (only followers you accept see your posts; accounts start public), hide your profile from signed-out visitors, hide your follow lists, choose who can message you, **read receipts** on/off. **Account standing** page with appeals. |
| **Moderation** | For moderators and admins only (checked by the database): report queue, remove/restore, clear profile details, suspend, ban, appeals, an append-only history, team management. See [docs/MODERATION.md](docs/MODERATION.md). |
| **Display** | **Dark mode**: follows the device's light/dark setting, or pick Light or Dark in Settings. Larger text option. Both saved on the device. |
| **Rules and privacy** | Plain-words **Rules** (`#/rules`) and **Privacy** (`#/privacy`) pages, linked from every page and from sign-up, with an optional contact address. |
| **Spam protection** | Rate limits on everything, lower limits for accounts under a day old, repeated-text and too-many-links checks, daily upload caps, 3 sign-ups a day per internet connection. |

**Browsing needs no account.** Guests can read public profiles and posts; anything that writes asks them to join.

---

## Technology

| Part | Used for |
|---|---|
| **React 19 + TypeScript + Vite** | The website. One page app with hash links (`…/#/explore`), so it works on any static host. |
| **GitHub Pages + GitHub Actions** | Free hosting. Every push to `main` tests, builds and publishes the site. |
| **Supabase** | Postgres database with row-level security (every permission rule lives here), file storage, live updates (Realtime), and sign-in. |
| **Supabase Edge Functions** (Deno) | Two small server functions: `create-profile` (checks the bot test and sign-up limits) and `delete-account`. |
| **Sign in with Ethereum (SIWE)** via `viem` + `@scure/bip39` | The no-email, no-password sign-in. The recovery key never leaves the device; the server only sees a signature. No wallet, money or blockchain is involved. |
| **Cloudflare Turnstile** | The "are you human" check on sign-up. |
| **Vitest, Testing Library, PGlite** | Automated tests, including the real database migrations running on a real Postgres engine. |

There is no other server. The website talks to Supabase directly, and the database decides what each person may do.

---

## Install and run it on your PC

You need **Node.js 24** or newer (`node --version` to check) and **git**.

```
git clone https://github.com/<your-github-name>/socialite.git
cd socialite
npm install
npm run dev
```

Open http://localhost:5173. Without Supabase settings the site still loads and shows a yellow **"Not connected to
Supabase"** notice; anything that needs the database says it isn't available. To make it work, do the next two
sections.

| Command | What it does |
|---|---|
| `npm run dev` | Runs the site locally; changes show up straight away. |
| `npm test` | Runs all automated tests (583), including the database rules on a real Postgres engine. About a minute. |
| `npm run typecheck` | Checks the TypeScript types. |
| `npm run build` | Type-checks, builds the site into `dist/`, then scans `dist/` for secret keys. |
| `npm run preview` | Serves the built `dist/` folder, to check the real build. |
| `npm run check:secrets` | Scans the code for Supabase secret keys. |
| `npm run check:browser` | Clicks through every page in a real (headless) Chrome or Edge at desktop and phone sizes. Start `npx vite --port 5199 --strictPort` first. See [Testing](#testing). |

---

## Supabase setup

Make **two** Supabase projects (both free): one for testing (`socialite-dev`) and one for the live site
(`socialite-prod`). Do these steps for each. The testing guide [docs/TESTING-ACCOUNTS.md](docs/TESTING-ACCOUNTS.md)
§B1 has the same steps with more detail.

1. **Create the project** at https://supabase.com → **New project**. Save the database password somewhere safe.
2. **Sign-in method.** **Authentication → Sign In / Providers**:
   - **Web3 Wallet → Ethereum**: **on**.
   - **Email**: off. **Anonymous sign-ins**: off.
   - **Allow new users to sign up**: on.
3. **Website address.** **Authentication → URL Configuration**:

   | | Testing project | Live project |
   |---|---|---|
   | Site URL | `http://localhost:5173` | `https://<your-github-name>.github.io/socialite/` |
   | Redirect URLs | `http://localhost:5173/**` | `https://<your-github-name>.github.io/socialite/**` **and** `https://<your-github-name>.github.io/` (Supabase's sign-in check also requires the bare site address; without it every sign-in on the live site fails with "…Domain that does not match the one in URI…") |

   If you name the GitHub repository something other than `socialite`, use that name instead everywhere.
4. **Database, storage and live updates**: see [Database setup and migrations](#database-setup-and-migrations).
5. **Server functions.** Copy `supabase/functions/.env.example` to `supabase/functions/.env` (never committed) and fill it in:

   | Setting | Testing project | Live project |
   |---|---|---|
   | `TURNSTILE_SECRET_KEY` | `1x0000000000000000000000000000000AA` (Cloudflare's always-pass test secret) | Your **real** Turnstile secret key |
   | `ALLOWED_ORIGINS` | `http://localhost:5173` | `https://<your-github-name>.github.io` (no path, no trailing slash, no localhost) |

   Then, with the CLI linked to that project (next section):
   ```
   npx supabase secrets set --env-file supabase/functions/.env
   npx supabase functions deploy create-profile
   npx supabase functions deploy delete-account
   ```
   If a deploy says Docker isn't running, add `--use-api` to the end.
6. **Cloudflare Turnstile** (live site only): https://dash.cloudflare.com → **Turnstile → Add widget**, hostname
   `<your-github-name>.github.io`, mode *Managed*. Copy the **site key** (public, goes into GitHub) and the **secret
   key** (goes only into step 5). The always-pass test keys must never be used for the live site: they let bots
   through.
7. **Live project only, before inviting anyone:**
   - **Settings → Billing → Spend cap**: leave it **on**, so you can never get a surprise bill.
   - **Advisors → Security Advisor**: run it. Any **error** should be sent to me before launch; warnings about
     things this project chose deliberately (for example, leaked-password protection, since there are no
     passwords) can be ignored.
   - [Create an administrator](#create-an-administrator) for yourself.

---

## Environment variables

The website needs **three public values** (and one optional one). They end up inside the website's code, so anyone can read them. That is
by design: the database rules protect everything.

| Variable | Where to find it | Example |
|---|---|---|
| `VITE_SUPABASE_URL` | Supabase → **Project Settings → Data API** → Project URL | `https://abcdefghijklmnop.supabase.co` |
| `VITE_SUPABASE_PUBLISHABLE_KEY` | Supabase → **Project Settings → API Keys** → *publishable* key | `sb_publishable_…` |
| `VITE_TURNSTILE_SITE_KEY` | Cloudflare → Turnstile → your widget → **site key** (testing: `1x00000000000000000000AA`) | `0x4AAAA…` |
| `VITE_CONTACT` *(optional)* | How people can reach you, shown on Rules and Privacy: an email address or an `https://` address (for example a contact form). Leave it empty and those pages point people to the Report button instead. It's public, so use an address you don't mind being seen. | `socialite.team@example.org` |

- **On your PC:** copy `.env.example` to `.env.local` and fill them in (use the **testing** project). `.env.local` is
  git-ignored. Restart `npm run dev` afterwards. **Settings → Connection** in the site should say **Connected**.
- **On GitHub:** they are repository **variables** (not secrets): see [Publish on GitHub Pages](#publish-on-github-pages).
  Use the **live** project's values there.

> **Never put a secret key anywhere in the website or in GitHub:** not the `sb_secret_…` key, not the old
> `service_role` key, not the Turnstile secret, not the database password. Only the Edge Functions get the
> Turnstile secret (via `supabase secrets set`), and Supabase gives them its own key automatically. Three
> safeguards: the site refuses to start with a secret key, `npm run build` and the GitHub workflow fail if one
> appears in the code, and `.env`, `.env.local` and `supabase/functions/.env` are git-ignored.

---

## Database setup and migrations

All tables, permission rules (row-level security), database functions, storage buckets and live-update settings are
plain SQL files in [supabase/migrations/](supabase/migrations/), applied in order:

| File | Adds |
|---|---|
| `20261206120000_identity.sql` | Profiles, usernames and look-alike protection, avatars bucket |
| `20261207120000_social.sql` | Posts, follows, feeds, header images |
| `20261208120000_media_interactions.sql` | Photos and video, likes, comments, reposts and quotes |
| `20261209120000_messages_notifications.sql` | Chats, groups, notifications, live updates |
| `20261210120000_moderation_privacy.sql` | Blocking, reports, moderation, privacy settings, spam limits |
| `20261211120000_search.sql` | Search for people and posts (turns on Supabase's built-in `pg_trgm` extension for fast name search) |
| `20261212120000_private_accounts_receipts.sql` | Private accounts and follow requests, read receipts, messages taken out of Notifications |
| `20261213120000_comment_likes.sql` | Hearts on comments, with a count and a "liked your comment" notification |

To apply them to a project (do the **testing** project first, check it, then the **live** one):

```
npx supabase login
npx supabase link --project-ref <project-ref>
npx supabase db push
```

- The **project ref** is the random part of the project URL: `https://<project-ref>.supabase.co`.
- `db push` lists the files it will apply and asks for the database password. It only applies files the project
  hasn't had yet, so it is safe to run again.
- To switch between projects, run `npx supabase link --project-ref …` again with the other ref.
- Never change an old migration file once it has been applied. A change goes in a **new** file with a later number.

---

## Create an administrator

The website has no "make me admin" button, on purpose. After creating your own account on the live site:

1. Supabase (live project) → **SQL Editor** → **New query**.
2. Paste, with your username (lowercase, no @):
   ```sql
   insert into public.staff (user_id, role)
   select id, 'admin' from public.profiles where username = 'your_username';
   ```
3. **Run**. It must say *1 row affected* (0 rows means a spelling mistake).
4. Reload the site: a **Moderation** link appears in the sidebar.

Add moderators from **Moderation → Team** on the site. Roles, what each can do, the spam limits, what stays private
and what account deletion does are all in [docs/MODERATION.md](docs/MODERATION.md).

---

## Publish on GitHub Pages

[.github/workflows/deploy.yml](.github/workflows/deploy.yml) runs on every push to `main`: install → secret scan →
all tests → build → publish. Pull requests are tested and built but not published. If any test fails, nothing is
published.

**One-time setup:**

1. On GitHub, create a **public** repository named `socialite` (free Pages needs a public repository; the code
   contains no secrets). Don't add a README or licence there.
2. In this folder:
   ```
   git init -b main
   git add .
   git commit -m "SociaLite 0.9.0"
   git remote add origin https://github.com/<your-github-name>/socialite.git
   git push -u origin main
   ```
   Before the `commit`, run `git status` and check that no `.env`, `.env.local` or `supabase/functions/.env` is
   listed. They're git-ignored, so they shouldn't be.
3. Repository → **Settings → Pages → Build and deployment → Source: GitHub Actions**.
4. Repository → **Settings → Secrets and variables → Actions → Variables** tab → **New repository variable**, three
   times: `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`, `VITE_TURNSTILE_SITE_KEY`, with the **live**
   project's values and your **real** Turnstile site key. Add `VITE_CONTACT` too if you want a contact address. (Variables, not secrets: they're public anyway, and
   variables show up in the build log so mistakes are easy to spot.)
5. Repository → **Actions** → **Deploy to GitHub Pages** → **Run workflow** (or push any change). When it's green,
   the site is at `https://<your-github-name>.github.io/socialite/`.

**Why it works under `/socialite/`:** the build uses relative paths (`base: './'` in `vite.config.ts`), so it works
under any repository name with no setting to change. Page addresses use a `#` (`…/socialite/#/u/alice`), so
**refreshing any page or opening a shared link always works**. GitHub Pages only ever has to serve `index.html`.

**Every later release:** apply any new migration to the testing project, test, apply it to the live project
(`db push`), redeploy any changed function, then push to `main`. Do the database first: the new website may need it.

---

## Backups

The free Supabase plan keeps **no backups**, so SociaLite includes a weekly backup job
([.github/workflows/backup.yml](.github/workflows/backup.yml)). Every Monday it copies the whole database, **checks
that the copy restores** into a throwaway database, **encrypts** it with a passphrase only you know, and attaches it
to the job's page on GitHub for 90 days. The copy includes private messages, which is why it's encrypted before it
leaves GitHub's machine: anyone who can see the job sees only scrambled bytes.

**Turn it on (once, after publishing):**

1. Supabase (the **live** project) → **Connect** (top of the dashboard) → **Session pooler** → copy the connection
   string, and put your **database password** in place of `[YOUR-PASSWORD]`. (GitHub's machines can't use the
   "Direct connection" one.) If you've forgotten the password: **Project Settings → Database → Reset database
   password**.
2. Make up a long **backup passphrase** (for example five random words) and store it in your password manager.
   **Without it, nobody can open a backup, including you.**
3. GitHub repository → **Settings → Secrets and variables → Actions → Secrets** tab (secrets this time, not
   variables) → **New repository secret**, twice: `SUPABASE_DB_URL` = the connection string, `BACKUP_PASSPHRASE` =
   the passphrase.
4. **Actions → Weekly database backup → Run workflow** to try it now. It should finish green in a few minutes, with a
   file named `socialite-db-<date>` at the bottom of the run's page. Until the two secrets exist the job only prints
   a warning and does nothing.

**What's not in it:** photos and videos (Supabase Storage files; their list is backed up, the files themselves are
not), the Edge Functions (they're in this repository anyway), and dashboard settings (Auth, API keys). Keep this
README's setup steps as the record of those.

**Restore (only if something went badly wrong):** download the file from the run's page, unzip it, then:

```
gpg -d socialite-db-<date>.tar.gz.gpg > backup.tar.gz      # asks for your passphrase
tar -xzf backup.tar.gz                                     # gives roles.sql, schema.sql, data.sql
psql --single-transaction --variable ON_ERROR_STOP=1 --file roles.sql --file schema.sql \
  --command 'SET session_replication_role = replica' --file data.sql --dbname "<connection string of a NEW, empty project>"
```

That's Supabase's own restore procedure ([Backup and restore using the CLI](https://supabase.com/docs/guides/platform/migrating-within-supabase/backup-restore)):
restore into a **new** project, check it, then point the site at it. `gpg` and `psql` come with Git for Windows and
PostgreSQL respectively; ask for help the first time.

---

## Testing

**Automated (`npm test`, 649 tests, about a minute, no setup):** the database rules on the real migrations, as
signed-out visitors, members, other members, moderators and admins (including every moderator function refused to
members); the two server functions; and every journey clicked through in a simulated browser. What each file
proves: [docs/TESTING-ACCOUNTS.md](docs/TESTING-ACCOUNTS.md) Part A.

**Real browser (`npm run check:browser`):** drives every page in headless Chrome or Edge at desktop (1280×800) and
phone (390×844) sizes, as a guest, a member, a moderator, an admin and a suspended member, plus 19 journeys in light and dark mode (sign up,
restore, search, private account requests, the message banner and Sent/Seen, post a real photo, post a video recorded by the browser itself, message, moderate, delete…). It flags console errors, broken links, broken images,
sideways scrolling on phones and, with `AXE_PATH` pointing at `axe.min.js` from the `axe-core` package,
accessibility problems. It uses the in-memory test server ([e2e/harness.tsx](e2e/harness.tsx)), not Supabase:

```
VITE_TURNSTILE_SITE_KEY= npx vite --port 5199 --strictPort --bypass-lock   # terminal 1 (no bot check, alongside npm run dev)
npm run check:browser                      # terminal 2
```

**By hand against a real Supabase project:** [docs/TESTING-ACCOUNTS.md](docs/TESTING-ACCOUNTS.md) Part B walks
through every click (B2 accounts, B3 feed, B4 media and interactions, B5 messages and notifications, B6 safety and
moderation). Do this on the testing project, then a shorter pass on the live site (see the release report).

---

## Known limitations

- **Live Supabase project checked only partly by hand so far**: sign-up, profile and admin work on the real
  project; the rest of [docs/TESTING-ACCOUNTS.md](docs/TESTING-ACCOUNTS.md) Part B is still to do.
- **Seen** updates about every 8 seconds while a chat is open (or immediately when a new message arrives), not
  instantly. A private account's **name, picture, bio and counts stay public** so people can find it.
- **The weekly backup job hasn't run for real yet**: it needs the published repository and its two secrets
  ([Backups](#backups)). Run it once by hand and check it goes green. It doesn't copy photos and videos.
- **The Rules and Privacy pages are plain-words starting points, not legal advice.** Read them, change anything
  you disagree with (`src/pages/InfoPages.tsx`), and get advice if you run SociaLite for a large or paying audience
  or in a country with specific rules (for example the EU's GDPR or the UK's Online Safety Act).
- **Search** matches whole words from their start ("paint" finds "painting", not "repaint"), and doesn't fix
  typos in post searches. People search shows up to 50 results.
- **Messages are not end-to-end encrypted.** The database owner (you) can technically read them. The site says so.
- **Losing the recovery key means losing the account.** There is no email to reset it. Members are told this clearly
  when they join, and can keep an encrypted copy on their device.
- **@mentions** don't send notifications, and **messages can't carry photos**.
- **Video** must be MP4/WebM up to 45 MB and 60 seconds; iPhone HEIC photos and `.mov` videos need converting first
  (the site explains this).
- **Spam limits slow abuse, they don't stop it.** Someone with many internet connections can still make accounts.
  Moderators can suspend and ban.
- **GitHub Pages is for non-commercial use.** Fine for a community site; a business would need other hosting.
- The logo is a placeholder until `brand/logo.png` is supplied.

---

## Operating costs

| Size of community | Expected cost |
|---|---|
| Starting out (up to a few hundred active people, mostly text and photos) | **$0 a month**: GitHub Pages and the Supabase Free plan |
| Busy, or lots of video | **$25 a month** (Supabase Pro) |
| Optional custom domain | about **$10–15 a year** |

What runs out first on the free plan: **file storage (1 GB)**, about 5,000 photos or 20–40 videos, and **data
downloaded (5 GB a month)**, about 25,000 photo views or 100 video views. Other free limits (500 MB database, 50,000
monthly users, 200 people connected live at once) are far away. The free plan also **pauses a project after a week
with no activity** (resume it from the dashboard) and has **no backups**.

Supabase Pro ($25/month) gives 100 GB storage, 250 GB downloads, daily backups and no pausing. With the **spend cap
on** (the default), going over a limit slows or stops things rather than charging you. Watch **Usage** in the
Supabase dashboard monthly. Details and sources: [ARCHITECTURE.md](ARCHITECTURE.md) §6.

---

## Project layout

```
index.html               Page shell. The build adds the Content-Security-Policy here.
vite.config.ts           Build settings and the CSP rules.
.env.example             Template for the website's public settings.
.github/workflows/       The GitHub Pages workflow.
docs/TESTING-ACCOUNTS.md Setting up Supabase and testing every journey by hand.
docs/MODERATION.md       Roles, making yourself admin, spam limits, privacy, what account deletion does.
scripts/check-secrets.mjs  Fails if a Supabase secret key is found.
scripts/browser-check.mjs  Real-browser check of every page (see Testing).
e2e/                     The page that check drives (in-memory test server; never deployed).
supabase/
  migrations/            Database tables, rules (RLS) and functions, as numbered SQL files.
  functions/             Edge Functions (create-profile, delete-account) and shared rules.
  tests/supabase-stub.sql  TEST ONLY: the bits of Supabase the migrations need, for PGlite.
src/
  main.tsx               Entry point: providers + hash router.
  routes.tsx             Every page address.
  styles/                Design tokens (colours, type, spacing) and component styles.
  components/            Reusable pieces (buttons, panels, post cards, report/block buttons…).
  pages/                 One file per page.
  lib/account/           Account operations and the signed-in state.
  lib/social/            Posts, follows, feeds, paging, text formatting.
  lib/inbox/             Messages, group chats, notifications and live updates.
  lib/safety/            Blocking, reporting, privacy settings, appeals and moderation.
  lib/identity/          Recovery key, sign-in signature, encrypted device copy, picture processing.
  lib/media/             Photo/video checks, resizing and uploads.
  test/                  Automated tests (test/db: database rules; test/functions: server functions).
```

### Design system in brief
- **Colours:** warm off-white paper with dark text and one deep-pink accent (`--color-accent`). The bright logo pink
  (`--color-brand`) is used only for the logo mark, because it is too light for readable text. A test checks every
  text/background pair for WCAG AA contrast.
- **Panels** with small monospace title bars give an old-forum feel.
- **Motion:** only short hover fades and a loading spinner, reduced further if your device asks for less motion.
- **Accessibility:** skip link, labelled landmarks, focus moved to each new page's heading, visible focus outlines,
  labelled fields, status and alert roles, and button names that match their visible text. Checked with axe-core on
  every page at both screen sizes.
