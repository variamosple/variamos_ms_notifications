import type { JsonValue } from "../../Domain/Entities/JsonValue.js";
import type { Notification } from "../../Domain/Entities/Notification.js";
import type { UserPreferences } from "../../Domain/Entities/UserPreferences.js";
import type { NotificationCounts } from "../../Domain/Repositories/INotificationRepository.js";

// HTTP answers of the service, written out field by field: a change of the
// entities does not change what the clients receive. The actor (the account
// of the administrator who sent an announcement or assigned a bug) stays in
// the database: no screen shows it, and it is an identifier of the platform
// (NOT-09, EV-152), already left out of the realtime message. The recipient
// stays there too: it is always the user of the access token, who has no
// use for it, and the realtime message leaves it out as well.
export interface NotificationResponse {
  id: string;
  templateKey: string;
  variables: Record<string, JsonValue>;
  metadata: Record<string, JsonValue>;
  isRead: boolean;
  readAt: Date | null;
  createdAt: Date;
  deletedAt: Date | null;
}

/**
 * POST /notifications: how many notifications the send created. Not the
 * notifications themselves: their size grows with the recipients, and the
 * sender reads none of it (NOT-05).
 */
export interface SendResponse {
  created: number;
}

/** GET /notifications/counts: unread in the inbox, inbox, trash. */
export interface CountsResponse {
  unread: number;
  inbox: number;
  trash: number;
}

export interface PreferencesResponse {
  userId: string;
  emailEnabled: boolean;
  inAppEnabled: boolean;
  mutedEventTypes: string[];
}

export const toNotificationResponse = (
  notification: Notification,
): NotificationResponse => ({
  id: notification.id,
  templateKey: notification.templateKey,
  variables: notification.variables,
  metadata: notification.metadata,
  isRead: notification.isRead,
  readAt: notification.readAt,
  createdAt: notification.createdAt,
  deletedAt: notification.deletedAt,
});

export const toSendResponse = (
  created: readonly Notification[],
): SendResponse => ({ created: created.length });

export const toPreferencesResponse = (
  preferences: UserPreferences,
): PreferencesResponse => ({
  userId: preferences.userId,
  emailEnabled: preferences.emailEnabled,
  inAppEnabled: preferences.inAppEnabled,
  mutedEventTypes: [...preferences.mutedEventTypes],
});

export const toCountsResponse = (
  counts: NotificationCounts,
): CountsResponse => ({
  unread: counts.unread,
  inbox: counts.inbox,
  trash: counts.trash,
});
