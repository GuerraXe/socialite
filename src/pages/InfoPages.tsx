import { Link } from 'react-router';
import { PageHeader } from '../components/PageHeader';
import { Panel } from '../components/Panel';
import { contact } from '../lib/config';

/**
 * The site's rules and privacy pages. Written in plain words, and kept in step
 * with what the database actually enforces (docs/MODERATION.md). The site
 * owner can change the wording here; the facts on the Privacy page should only
 * change when the code does.
 */

/** How to reach the site owner, or a plain note that no address was set. */
export function ContactLine() {
  if (!contact) {
    return (
      <p>
        To raise a problem with a post, comment or profile, use its <strong>Report</strong> button. Moderators review
        every report.
      </p>
    );
  }
  return (
    <p>
      To contact the people who run SociaLite:{' '}
      <a href={contact.href} {...(contact.kind === 'web' ? { target: '_blank', rel: 'noopener noreferrer' } : {})}>
        {contact.text}
      </a>
      . For a problem with a post, comment or profile, the <strong>Report</strong> button is quicker.
    </p>
  );
}

export function RulesPage() {
  return (
    <>
      <PageHeader
        title="Rules"
        intro="SociaLite is a small, friendly place. These rules apply to everything you post, comment, send or put on your profile."
      />
      <div className="stack prose">
        <Panel title="The rules">
          <ol className="prose__list">
            <li>
              <strong>Be kind.</strong> No harassment, bullying, threats, or piling on someone. Disagree with ideas, not
              people.
            </li>
            <li>
              <strong>No hate.</strong> Nothing attacking people for who they are: race, ethnicity, religion, gender,
              sexuality, disability, or similar.
            </li>
            <li>
              <strong>No violence or gore.</strong> Don't threaten, encourage or glorify violence, or post graphic
              images.
            </li>
            <li>
              <strong>No sexual content.</strong> Keep it suitable for everyone. Anything sexual involving minors is
              removed at once, the account is banned, and it may be reported to the authorities.
            </li>
            <li>
              <strong>Look after each other.</strong> Don't encourage self-harm or eating disorders. If you're
              struggling, please reach out to someone you trust or a local helpline.
            </li>
            <li>
              <strong>Nothing illegal.</strong> No selling drugs or weapons, scams, stolen material, or sharing other
              people's private information.
            </li>
            <li>
              <strong>Be yourself.</strong> Don't pretend to be another person or organisation in a misleading way.
              Parody accounts must say so.
            </li>
            <li>
              <strong>No spam.</strong> No repeated posts, mass following, link dumps or advertising. The site also
              limits how fast anyone can post, follow and message.
            </li>
            <li>
              <strong>Only post what you're allowed to.</strong> Your own photos and videos, or ones you have permission
              to share.
            </li>
          </ol>
        </Panel>

        <Panel title="Who can join">
          <p>
            You must be at least 13 years old, or older if the law where you live requires it. One person may have more
            than one account, but not to get around a suspension or ban.
          </p>
        </Panel>

        <Panel title="What happens if someone breaks a rule">
          <ul className="prose__list">
            <li>
              Anyone can <strong>report</strong> a post, comment or profile. The person reported is never told who
              reported them.
            </li>
            <li>
              Moderators can <strong>remove</strong> a post or comment, clear parts of a profile, <strong>suspend</strong>{' '}
              an account for 1 to 365 days, or <strong>ban</strong> it.
            </li>
            <li>
              Every decision comes with a reason, which you can see on <Link to="/standing">Account standing</Link>.
              You can <strong>appeal</strong> each decision once, and the team looks at it again.
            </li>
            <li>
              Moderators can't read private messages. If someone bothers you in messages, <strong>block</strong> them:
              they can't contact you again.
            </li>
          </ul>
        </Panel>

        <Panel title="Using SociaLite">
          <ul className="prose__list">
            <li>What you post stays yours. By posting it, you let SociaLite show it to the people your settings allow.</li>
            <li>
              SociaLite is run by volunteers, for free, as it is. It may change, go down, or close. Keep your own
              copies of anything important.
            </li>
            <li>These rules may change. Big changes will be announced on the site.</li>
          </ul>
        </Panel>

        <Panel title="Contact">
          <ContactLine />
          <p>
            See also: <Link to="/privacy">Privacy</Link>.
          </p>
        </Panel>
      </div>
    </>
  );
}

export function PrivacyPage() {
  return (
    <>
      <PageHeader
        title="Privacy"
        intro="What SociaLite keeps about you, who can see it, and how to remove it. No ads, no tracking, no selling data."
      />
      <div className="stack prose">
        <Panel title="What we never ask for">
          <p>
            No email address, phone number, real name or password. Your account is protected by a 24-word{' '}
            <strong>recovery key</strong> that stays on your device. SociaLite never sees it, so nobody can reset it
            for you: keep it safe.
          </p>
        </Panel>

        <Panel title="What is public">
          <p>
            Your username, display name, bio, profile picture and header, when you joined, your posts, comments and
            reposts, your follower and post counts, and who you follow and who follows you.
          </p>
          <p>
            With a <strong>private account</strong>, your name, picture, bio and counts stay visible so people can find
            you, but only followers you accept can see your posts and your follow lists. Private posts can't be
            reposted or quoted.
          </p>
          <p>
            In <Link to="/settings">Settings → Privacy</Link> you can hide your profile and posts from people who
            aren't signed in, hide your follower lists (the counts stay visible), make your account private, choose who
            can message you, and turn off read receipts (then nobody sees when you've read their messages, and you don't
            see theirs).
          </p>
        </Panel>

        <Panel title="What is private">
          <ul className="prose__list">
            <li>
              <strong>Messages and group chats</strong>: only the people in the chat can read them in the app.
              Moderators can't. They are not end-to-end encrypted, so the site's operators could technically read them
              in the database. Don't share anything you couldn't afford to have seen.
            </li>
            <li>
              <strong>Your notifications</strong>, who you blocked, and what you reported: only you (and moderators,
              for reports).
            </li>
            <li>
              <strong>Your network (IP) address</strong>: when you create an account it is turned into a scrambled code
              that can't be turned back, used only to limit sign-ups from one place, and deleted after 2 days.
            </li>
          </ul>
        </Panel>

        <Panel title="Who handles your data">
          <ul className="prose__list">
            <li>
              <strong>Supabase</strong> stores the database, photos and videos.
            </li>
            <li>
              <strong>Cloudflare Turnstile</strong> checks you're not a robot when you create an account. It sees
              basic browser information at that moment only.
            </li>
            <li>
              <strong>GitHub Pages</strong> serves the website itself and, like any web host, sees your network
              address when you load it.
            </li>
          </ul>
          <p>There are no ads, analytics, tracking pixels or third-party cookies.</p>
        </Panel>

        <Panel title="On your device">
          <p>
            Your browser stores your sign-in, your display preferences (text size, light or dark), and, only if you chose it, an encrypted copy of
            your recovery key that only this browser can unlock. Signing out removes the sign-in.
          </p>
        </Panel>

        <Panel title="Deleting your account">
          <p>
            <Link to="/settings">Settings → Delete account</Link> erases your profile, pictures, posts, comments,
            photos, videos, likes, follows and the messages you sent, straight away. Your username is held for 30 days so
            nobody can pretend to be you, then it's free. Reports you sent are kept without your name so moderators can
            finish them, and the moderation history keeps a record of past decisions.
          </p>
        </Panel>

        <Panel title="Contact">
          <ContactLine />
          <p>
            See also: <Link to="/rules">Rules</Link>.
          </p>
        </Panel>
      </div>
    </>
  );
}
