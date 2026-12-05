import { requireRecipient } from "../Domain/Errors/NotificationErrors.js";
import type {
  INotificationRepository,
  NotificationCounts,
} from "../Domain/Repositories/INotificationRepository.js";

/**
 * How many notifications a user has: the unread ones of the inbox (the
 * badge of the bell), the inbox and the trash (EV-156, CMP-03).
 */
export class GetNotificationCountsUseCase {
  constructor(private readonly notificationRepo: INotificationRepository) {}

  // The user of the access token; an empty one is still refused (CA-NT-01)
  public async execute(recipientId: string): Promise<NotificationCounts> {
    return await this.notificationRepo.countAll(requireRecipient(recipientId));
  }
}
