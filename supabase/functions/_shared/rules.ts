/**
 * Identity rules shared by the website and the Edge Functions, so both give
 * the same answers. The database (supabase/migrations) is still the final
 * authority; these exist for instant, friendly feedback and early rejection.
 *
 * Plain TypeScript with no imports: it runs unchanged in the browser (Vite),
 * in Node (tests) and in Deno (Edge Functions).
 */

export const LIMITS = {
  usernameMin: 3,
  usernameMax: 20,
  displayName: 50,
  bio: 300,
  post: 5000,
  comment: 2000,
  altText: 1000,
  message: 4000,
  groupTitle: 80,
  groupMembers: 50,
  reportDetails: 1000,
  appeal: 2000,
  modReason: 500,
  suspensionDaysMax: 365,
} as const;

/**
 * Spam limits the database enforces (migration 20261210120000_moderation_privacy.sql),
 * for explaining them on screen. "new" = an account in its first 24 hours.
 */
export const SPAM_LIMITS = {
  postsPerHour: { normal: 30, new: 10 },
  commentsPerHour: { normal: 60, new: 20 },
  followsPerHour: { normal: 100, new: 30 },
  likesPerHour: { normal: 300, new: 100 },
  messagesPerMinute: { normal: 30, new: 10 },
  messagesPerHour: { normal: 300, new: 60 },
  newChatsPerHour: { normal: 20, new: 5 },
  photosPerDay: { normal: 60, new: 10 },
  videosPerDay: { normal: 3, new: 1 },
  uploadsPerDay: { normal: 100, new: 30 },
  linksPerText: { normal: 10, new: 2 },
  reportsPerHour: 20,
  signupsPerAddressPerDay: 3,
} as const;

/** Why something is reported. Same list as the reports_reason check in the database. */
export const REPORT_REASONS = [
  { value: 'spam', label: 'Spam or scam', hint: 'Advertising, fake offers, repeated junk.' },
  { value: 'harassment', label: 'Harassment or bullying', hint: 'Targeting or threatening a person.' },
  { value: 'hate', label: 'Hate', hint: 'Attacks on people for who they are.' },
  { value: 'violence', label: 'Violence or threats', hint: 'Threats, or glorifying violence.' },
  { value: 'sexual', label: 'Sexual content', hint: 'Nudity or sexual content, especially involving minors.' },
  { value: 'self_harm', label: 'Self-harm', hint: 'Someone may be at risk of hurting themselves.' },
  { value: 'illegal', label: 'Illegal', hint: 'Content that breaks the law.' },
  { value: 'impersonation', label: 'Impersonation', hint: 'Pretending to be someone else.' },
  { value: 'other', label: 'Something else', hint: 'Explain in the details below.' },
] as const;

export type ReportReason = (typeof REPORT_REASONS)[number]['value'];

export const reportReasonLabel = (value: string) => REPORT_REASONS.find((r) => r.value === value)?.label ?? value;

export const USERNAME_RULE_TEXT = 'Usernames are 3–20 characters: lowercase letters, numbers and underscores.';

/** What people type → the stored form: trimmed, no leading @, lowercase. */
export function normalizeUsername(raw: string): string {
  return raw.trim().replace(/^@/, '').toLowerCase();
}

/** Same rule as the profiles_username_format constraint. */
export function usernameFormatError(name: string): string | null {
  if (name.length < LIMITS.usernameMin) return `Too short. ${USERNAME_RULE_TEXT}`;
  if (name.length > LIMITS.usernameMax) return `Too long. ${USERNAME_RULE_TEXT}`;
  if (!/^[a-z0-9_]+$/.test(name)) return `Only lowercase letters, numbers and underscores. ${USERNAME_RULE_TEXT}`;
  if (!/[a-z0-9]/.test(name)) return 'Use at least one letter or number.';
  return null;
}

/** Counts characters the way Postgres char_length does (code points, not UTF-16 units). */
export function charCount(text: string): number {
  return [...text].length;
}

// Same character classes as public.is_clean_text() in the migration.
const CONTROL = /[\u0001-\u0008\u000B-\u001F\u007F\u0009]/;
const CONTROL_SINGLE_LINE = /[\u0001-\u001F\u007F]/;
const INVISIBLE = /[­​-‏‪-‮⁠-⁤⁦-⁩﻿]/;

export type CleanResult = { ok: true; value: string | null } | { ok: false; error: string };

/**
 * Tidies an optional text field (display name, bio): Unicode-normalised,
 * surrounding whitespace removed, '' becomes null. Rejects text that's too long
 * or contains invisible / control characters used to disguise names.
 */
export function cleanOptionalText(
  raw: string | null | undefined,
  opts: { label: string; max: number; allowNewlines: boolean },
): CleanResult {
  const value = (raw ?? '').normalize('NFC').replace(/^\s+|\s+$/g, '');
  if (!value) return { ok: true, value: null };
  if (charCount(value) > opts.max) {
    return { ok: false, error: `${opts.label} can be at most ${opts.max} characters.` };
  }
  if ((opts.allowNewlines ? CONTROL : CONTROL_SINGLE_LINE).test(value) || INVISIBLE.test(value)) {
    return { ok: false, error: `${opts.label} contains hidden or control characters. Please retype it.` };
  }
  return { ok: true, value };
}

export const cleanDisplayName = (raw: string | null | undefined) =>
  cleanOptionalText(raw, { label: 'Display name', max: LIMITS.displayName, allowNewlines: false });

export const cleanBio = (raw: string | null | undefined) =>
  cleanOptionalText(raw, { label: 'Bio', max: LIMITS.bio, allowNewlines: true });

/**
 * A post's text: Unicode-normalised and trimmed, like the posts_body_valid
 * constraint expects. Unlike profile fields it is required.
 */
export function cleanPostBody(raw: string | null | undefined): CleanResult {
  const result = cleanOptionalText(raw, { label: 'Your post', max: LIMITS.post, allowNewlines: true });
  if (result.ok && result.value === null) return { ok: false, error: 'Write something first.' };
  return result;
}

/** A comment or reply: required, 1–2,000 characters, same cleaning as posts. */
export function cleanCommentBody(raw: string | null | undefined): CleanResult {
  const result = cleanOptionalText(raw, { label: 'Your comment', max: LIMITS.comment, allowNewlines: true });
  if (result.ok && result.value === null) return { ok: false, error: 'Write something first.' };
  return result;
}

/** A private message: required, 1–4,000 characters, same cleaning as posts. */
export function cleanMessageBody(raw: string | null | undefined): CleanResult {
  const result = cleanOptionalText(raw, { label: 'Your message', max: LIMITS.message, allowNewlines: true });
  if (result.ok && result.value === null) return { ok: false, error: 'Write something first.' };
  return result;
}

/** A group chat's name: required, one line, 1–80 characters. */
export function cleanGroupTitle(raw: string | null | undefined): CleanResult {
  const result = cleanOptionalText(raw, { label: 'The group name', max: LIMITS.groupTitle, allowNewlines: false });
  if (result.ok && result.value === null) return { ok: false, error: 'Give the group a name.' };
  return result;
}

/** Optional details with a report: up to 1,000 characters. */
export const cleanReportDetails = (raw: string | null | undefined) =>
  cleanOptionalText(raw, { label: 'The details', max: LIMITS.reportDetails, allowNewlines: true });

/** An appeal: required, up to 2,000 characters. */
export function cleanAppeal(raw: string | null | undefined): CleanResult {
  const result = cleanOptionalText(raw, { label: 'Your appeal', max: LIMITS.appeal, allowNewlines: true });
  if (result.ok && result.value === null) return { ok: false, error: 'Explain why the decision should change.' };
  return result;
}

/** A moderator's reason: required, up to 500 characters. Shown to the member and kept in the history. */
export function cleanModReason(raw: string | null | undefined): CleanResult {
  const result = cleanOptionalText(raw, { label: 'The reason', max: LIMITS.modReason, allowNewlines: true });
  if (result.ok && result.value === null) return { ok: false, error: 'Write a short reason. The member will see it.' };
  return result;
}

/** A photo description for people using screen readers: optional, one line, up to 1,000 characters. */
export const cleanAltText = (raw: string | null | undefined) =>
  cleanOptionalText(raw, { label: 'The description', max: LIMITS.altText, allowNewlines: false });

/** Answers from public.username_status(). */
export type UsernameStatus = 'available' | 'invalid' | 'reserved' | 'taken' | 'too_similar' | 'held';

export const USERNAME_STATUS_TEXT: Record<UsernameStatus, string> = {
  available: 'Available.',
  invalid: USERNAME_RULE_TEXT,
  reserved: 'That name is reserved. Please choose another.',
  taken: 'That username is taken.',
  too_similar: 'Too similar to an existing username (for example 1 vs l, or an extra underscore).',
  held: 'That username was given up recently and is on hold for 30 days, so nobody can impersonate its old owner.',
};

/** Error codes the database functions and Edge Functions return, in plain words. */
export const ERROR_TEXT: Record<string, string> = {
  username_invalid: USERNAME_STATUS_TEXT.invalid,
  username_reserved: USERNAME_STATUS_TEXT.reserved,
  username_taken: USERNAME_STATUS_TEXT.taken,
  username_too_similar: USERNAME_STATUS_TEXT.too_similar,
  username_held: USERNAME_STATUS_TEXT.held,
  username_rate_limited: 'You can change your username once every 30 days.',
  already_has_profile: 'This account already has a profile.',
  invalid_profile: 'Some profile details are not allowed. Check the display name and bio.',
  not_signed_in: 'You need to be signed in.',
  no_profile: 'This sign-in has no SociaLite profile.',
  suspended: 'This account is suspended.',
  bot_check_required: 'Please complete the "are you human" check.',
  bot_check_failed: 'The "are you human" check failed. Please try it again.',
  bot_check_not_configured: 'Sign-ups are switched off: the bot check is not configured on the server yet.',
  confirmation_mismatch: 'The username you typed does not match your account.',
  origin_not_allowed: 'This website address is not allowed to use the SociaLite server.',
  bad_request: 'The request was not understood.',
  invalid_post: 'That post is not allowed. Check its length and remove any hidden characters.',
  post_not_found: 'That post no longer exists.',
  comment_not_found: 'That comment no longer exists.',
  invalid_comment: 'That comment is not allowed. Check its length and remove any hidden characters.',
  media_invalid: 'One of the photos or the video was not accepted. Check the type and size, then try again.',
  media_not_uploaded: 'A photo or video did not finish uploading. Please try again.',
  upload_failed: 'The upload failed. Check your connection and try again.',
  invalid_message: 'That message is not allowed. Check its length and remove any hidden characters.',
  conversation_not_found: "That conversation isn't available. You may have left it or been removed.",
  user_not_found: "That member can't be found. They may have changed their username or left SociaLite.",
  group_full: 'A group can have at most 50 members.',
  group_needs_members: 'Add at least one other person to the group.',
  invalid_title: 'That group name is not allowed. Use 1–80 characters on one line.',
  rate_limited: "You're doing that too often. Please wait a while and try again. New accounts have lower limits for their first day.",
  cannot_message: "This member isn't accepting messages from you.",
  duplicate_content: "You've posted these exact words several times already. Repeating the same text is treated as spam.",
  too_many_links: 'That has too many links. You can include up to 10 (up to 2 in your first day on SociaLite).',
  signup_limited: 'Too many accounts were created from this internet connection today. Please try again tomorrow.',
  signups_busy: 'Sign-ups are paused for a short while because of an unusual number of new accounts. Please try again in an hour.',
  invalid_report: 'That report could not be sent. Pick a reason and keep the details under 1,000 characters.',
  report_not_found: 'That report has already been handled.',
  reason_required: 'Write a short reason (up to 500 characters). The member will see it.',
  invalid_duration: 'A suspension lasts 1–365 days.',
  is_banned: 'This account is banned. Only an administrator can lift a ban.',
  already_appealed: "You've already appealed this decision. Each decision can be appealed once.",
  appeal_not_allowed: "This decision can't be appealed. It may already have been reversed.",
  invalid_appeal: 'Explain your appeal in up to 2,000 characters.',
  appeal_not_found: 'That appeal has already been decided.',
  message_not_found: 'That message no longer exists.',
  not_allowed: "You're not allowed to do that.",
  server_error: 'Something went wrong on the server. Please try again.',
};

export function errorText(code: string | undefined | null): string {
  return (code && ERROR_TEXT[code]) || ERROR_TEXT.server_error;
}
