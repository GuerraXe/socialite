import type { RouteObject } from 'react-router';
import { AppShell } from './components/AppShell';
import { RouteError } from './components/RouteError';
import { AccountPage } from './pages/AccountPage';
import { CreatePostPage } from './pages/CreatePostPage';
import { ExplorePage } from './pages/ExplorePage';
import { PrivacyPage, RulesPage } from './pages/InfoPages';
import { FollowListPage } from './pages/FollowListPage';
import { HomePage } from './pages/HomePage';
import { ConversationPage } from './pages/ConversationPage';
import { MessagesPage } from './pages/MessagesPage';
import { NewConversationPage } from './pages/NewConversationPage';
import { NotFoundPage } from './pages/NotFoundPage';
import { NotificationsPage } from './pages/NotificationsPage';
import { PostPage } from './pages/PostPage';
import { ProfilePage } from './pages/ProfilePage';
import { SettingsPage } from './pages/SettingsPage';
import { UserProfilePage } from './pages/UserProfilePage';
import { StandingPage } from './pages/StandingPage';
import { ModerationPage, ModMemberPage, ModReportPage } from './pages/ModerationPage';

/**
 * All routes. They are used with a hash router (#/explore), because
 * GitHub Pages can only serve real files, not app paths like /explore.
 */
export const routes: RouteObject[] = [
  {
    element: <AppShell />,
    errorElement: <RouteError />,
    children: [
      {
        errorElement: <RouteError />,
        children: [
          { index: true, element: <HomePage /> },
          { path: 'explore', element: <ExplorePage /> },
          { path: 'new', element: <CreatePostPage /> },
          { path: 'messages', element: <MessagesPage /> },
          { path: 'messages/new', element: <NewConversationPage /> },
          { path: 'messages/:conversationId', element: <ConversationPage /> },
          { path: 'notifications', element: <NotificationsPage /> },
          { path: 'p/:postId', element: <PostPage /> },
          { path: 'profile', element: <ProfilePage /> },
          { path: 'u/:username', element: <UserProfilePage /> },
          { path: 'u/:username/followers', element: <FollowListPage kind="followers" /> },
          { path: 'u/:username/following', element: <FollowListPage kind="following" /> },
          { path: 'settings', element: <SettingsPage /> },
          { path: 'account', element: <AccountPage /> },
          { path: 'standing', element: <StandingPage /> },
          { path: 'rules', element: <RulesPage /> },
          { path: 'privacy', element: <PrivacyPage /> },
          { path: 'moderation', element: <ModerationPage tab="reports" /> },
          { path: 'moderation/appeals', element: <ModerationPage tab="appeals" /> },
          { path: 'moderation/members', element: <ModerationPage tab="members" /> },
          { path: 'moderation/history', element: <ModerationPage tab="history" /> },
          { path: 'moderation/team', element: <ModerationPage tab="team" /> },
          { path: 'moderation/reports/:reportId', element: <ModReportPage /> },
          { path: 'moderation/u/:username', element: <ModMemberPage /> },
          { path: '*', element: <NotFoundPage /> },
        ],
      },
    ],
  },
];
