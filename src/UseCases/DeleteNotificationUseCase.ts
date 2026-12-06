import type { Principal } from "../Domain/Entities/Principal.js";
import { NotificationNotFoundError } from "../Domain/Errors/NotificationErrors.js";
import { INotificationRepository } from "../Domain/Repositories/INotificationRepository.js";

export class DeleteNotificationUseCase {
  constructor(private readonly notificationRepo: INotificationRepository) {}

  /**
   * Moves the actor's own notification to the trash; any other one answers
   * "not found", so that its existence is not told. The recipient is part of
   * the update itself (NOT-07).
   */
  public async execute(id: string, actor: Principal): Promise<void> {
    const notification = await this.notificationRepo.moveToTrash(
      id,
      actor.userId,
    );
    if (!notification) {
      throw new NotificationNotFoundError(id);
    }
  }
}
