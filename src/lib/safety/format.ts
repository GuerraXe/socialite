import type { ModActionKind, ModPerson, ReportStatus, AppealStatus } from './api';

/** Plain words for a moderation decision. */
export const ACTION_LABELS: Record<ModActionKind, string> = {
  remove_post: 'Post removed',
  restore_post: 'Post restored',
  remove_comment: 'Comment removed',
  restore_comment: 'Comment restored',
  clear_profile: 'Profile details cleared',
  suspend: 'Suspended',
  unsuspend: 'Suspension lifted',
  suspension_expired: 'Suspension ended',
  ban: 'Banned',
  unban: 'Ban lifted',
  dismiss_report: 'Report dismissed',
  resolve_report: 'Report resolved',
  grant_appeal: 'Appeal granted',
  deny_appeal: 'Appeal denied',
  add_staff: 'Added to the moderation team',
  remove_staff: 'Removed from the moderation team',
};

export const actionLabel = (a: string) => ACTION_LABELS[a as ModActionKind] ?? a;

export const REPORT_STATUS_LABELS: Record<ReportStatus, string> = {
  open: 'Waiting for review',
  actioned: 'Action taken',
  dismissed: 'No action needed',
  closed: 'Handled with another report',
};

export const APPEAL_STATUS_LABELS: Record<AppealStatus, string> = {
  open: 'Appeal waiting for review',
  granted: 'Appeal granted',
  denied: 'Appeal denied',
};

/** "@alice", or a fallback for an account that no longer exists. */
export function modName(p: ModPerson | null, fallback = 'deleted account'): string {
  return p?.username ? `@${p.username}` : fallback;
}

/** "12 March 2027, 14:05" in the reader's time zone. */
export function dateTime(iso: string): string {
  return new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}
