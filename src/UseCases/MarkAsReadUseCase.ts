import { Notification } from "../Domain/Entities/Notification.js";
import type { Principal } from "../Domain/Entities/Principal.js";
import { NotificationNotFoundError } from "../Domain/Errors/NotificationErrors.js";
import { INotificationRepository } from "../Domain/Repositories/INotificationRepository.js";

export class MarkAsReadUseCase {
  constructor(private readonly notificationRepo: INotificationRepository) {}

  /**
   * Only the actor's own notification can be marked; any other one answers
   * "not found", so that its existence is not told. The recipient is part of
   * the update itself (NOT-07).
   */
  public async execute(id: string, actor: Principal): Promise<Notification> {
    const notification = await this.notificationRepo.markAsRead(
      id,
      actor.userId,
    );
    if (!notification) {
      throw new NotificationNotFoundError(id);
    }
    return notification;
  }
}
