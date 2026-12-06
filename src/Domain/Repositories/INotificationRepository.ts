import { Notification } from "../Entities/Notification.js";

/** How many notifications a user has: unread in the inbox, inbox, trash. */
export interface NotificationCounts {
  unread: number;
  inbox: number;
  trash: number;
}

export interface INotificationRepository {
  // New notifications only, saved together: all or none. A notification
  // whose send key its recipient already holds is left out; the result
  // holds only those saved (EV-99).
  saveMany(notifications: Notification[]): Promise<Notification[]>;
  findById(id: string): Promise<Notification | null>;
  // One notification of a recipient, changed in one statement that writes
  // only its own column: a change made at the same time on another column
  // stays, and a deleted notification is not written again (NOT-07). Null
  // when the recipient holds no notification with this id. Marking a read
  // notification, or trashing one in the trash, keeps its first date.
  markAsRead(id: string, recipientId: string): Promise<Notification | null>;
  moveToTrash(id: string, recipientId: string): Promise<Notification | null>;
  restore(id: string, recipientId: string): Promise<Notification | null>;
  findByRecipient(
    recipientId: string,
    page: number,
    limit: number,
    folder: "inbox" | "trash",
  ): Promise<Notification[]>;
  countUnread(recipientId: string): Promise<number>;
  // The three counts of a recipient, in one query (EV-156)
  countAll(recipientId: string): Promise<NotificationCounts>;
  markAllAsRead(recipientId: string): Promise<void>;
  emptyTrash(recipientId: string): Promise<void>;
  // Deletes, for every user, the notifications moved to the trash before
  // the date; returns how many (ADM-N16)
  purgeTrashedBefore(cutoff: Date): Promise<number>;
}
