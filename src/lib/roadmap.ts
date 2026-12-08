/**
 * Which build stage (ARCHITECTURE.md §8) delivers each feature, and whether it
 * is done. Pages use this so every "not built yet" notice names the same stage.
 */
export const ROADMAP = {
  identity: { stage: 2, label: 'Accounts (create, sign in, restore)', done: true },
  profiles: { stage: 3, label: 'Profiles', done: true },
  posts: { stage: 4, label: 'Posts, follows and the home feed', done: true },
  media: { stage: 5, label: 'Photos and video', done: true },
  interactions: { stage: 6, label: 'Likes, comments and reposts', done: true },
  notifications: { stage: 7, label: 'Notifications', done: true },
  search: { stage: 8, label: 'Search', done: true },
  messages: { stage: 9, label: 'Messages and group chats', done: true },
  moderation: { stage: 10, label: 'Moderation, privacy and safety', done: true },
} as const;

export type RoadmapFeature = keyof typeof ROADMAP;
