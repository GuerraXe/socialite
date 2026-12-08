import type { IconName } from './Icon';

export interface NavItem {
  to: string;
  label: string;
  icon: IconName;
}

/** The six main sections, in order. Used by both the sidebar and the mobile tab bar. */
export const MAIN_NAV: NavItem[] = [
  { to: '/', label: 'Home', icon: 'home' },
  { to: '/explore', label: 'Explore', icon: 'explore' },
  { to: '/new', label: 'Create Post', icon: 'create' },
  { to: '/messages', label: 'Messages', icon: 'messages' },
  { to: '/notifications', label: 'Notifications', icon: 'notifications' },
  { to: '/profile', label: 'Profile', icon: 'profile' },
];

/** Shorter labels for the narrow mobile tab bar. */
export const SHORT_LABELS: Record<string, string> = {
  'Create Post': 'Post',
  Notifications: 'Alerts',
};
