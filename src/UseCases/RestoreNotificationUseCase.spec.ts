import { beforeEach, describe, expect, it } from "vitest";
import { MockProxy, mock } from "vitest-mock-extended";
import { Notification } from "../Domain/Entities/Notification.js";
import { INotificationRepository } from "../Domain/Repositories/INotificationRepository.js";
import { RestoreNotificationUseCase } from "./RestoreNotificationUseCase.js";

const owner = { userId: "user-1" };

const saved = () =>
  new Notification({
    id: "id-1",
    recipientId: "user-1",
    actorId: null,
    templateKey: "key-1",
    variables: {},
    metadata: {},
    read: false,
    readTime: null,
    createdAt: new Date("2026-11-01T10:00:00Z"),
  });

describe("RestoreNotificationUseCase", () => {
  let notificationRepo: MockProxy<INotificationRepository>;
  let useCase: RestoreNotificationUseCase;

  beforeEach(() => {
    notificationRepo = mock<INotificationRepository>();
    useCase = new RestoreNotificationUseCase(notificationRepo);
  });

  it("takes the notification of its recipient out of the trash, in one update", async () => {
    const notification = saved();
    notificationRepo.restore.mockResolvedValue(notification);

    const result = await useCase.execute("id-1", owner);

    // The recipient is part of the update: no read before it (NOT-07)
    expect(notificationRepo.restore).toHaveBeenCalledWith("id-1", "user-1");
    expect(notificationRepo.findById).not.toHaveBeenCalled();
    expect(result).toBe(notification);
  });

  it("answers not found when the user holds no notification with this id", async () => {
    notificationRepo.restore.mockResolvedValue(null);

    await expect(useCase.execute("id-1", { userId: "user-2" })).rejects.toThrow(
      "Notification with ID 'id-1' not found",
    );
    expect(notificationRepo.restore).toHaveBeenCalledWith("id-1", "user-2");
  });
});
