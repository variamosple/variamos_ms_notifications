import { beforeEach, describe, expect, it } from "vitest";
import { MockProxy, mock } from "vitest-mock-extended";
import { INotificationRepository } from "../Domain/Repositories/INotificationRepository.js";
import { GetNotificationCountsUseCase } from "./GetNotificationCountsUseCase.js";

describe("GetNotificationCountsUseCase", () => {
  let notificationRepo: MockProxy<INotificationRepository>;
  let useCase: GetNotificationCountsUseCase;

  beforeEach(() => {
    notificationRepo = mock<INotificationRepository>();
    useCase = new GetNotificationCountsUseCase(notificationRepo);
  });

  it("gives the counts of the recipient", async () => {
    notificationRepo.countAll.mockResolvedValue({
      unread: 25,
      inbox: 35,
      trash: 4,
    });

    await expect(useCase.execute("user-1")).resolves.toEqual({
      unread: 25,
      inbox: 35,
      trash: 4,
    });
    expect(notificationRepo.countAll).toHaveBeenCalledWith("user-1");
  });

  it.each(["", "  "])(
    "refuses an empty recipient (%j) without counting",
    async (recipientId) => {
      await expect(useCase.execute(recipientId)).rejects.toThrow(
        "A recipient is required.",
      );
      expect(notificationRepo.countAll).not.toHaveBeenCalled();
    },
  );
});
