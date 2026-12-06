import { beforeEach, describe, expect, it } from "vitest";
import { MockProxy, mock } from "vitest-mock-extended";
import { UserPreferences } from "../Domain/Entities/UserPreferences.js";
import { IUserPreferencesRepository } from "../Domain/Repositories/IUserPreferencesRepository.js";
import { ManagePreferencesUseCase } from "./ManagePreferencesUseCase.js";

describe("ManagePreferencesUseCase", () => {
  let preferencesRepo: MockProxy<IUserPreferencesRepository>;
  let useCase: ManagePreferencesUseCase;

  beforeEach(() => {
    preferencesRepo = mock<IUserPreferencesRepository>();
    useCase = new ManagePreferencesUseCase(preferencesRepo);
  });

  it("should retrieve preferences, returning defaults if not found", async () => {
    preferencesRepo.findByUserId.mockResolvedValue(null);

    const result = await useCase.get("user-1");

    expect(result.userId).toBe("user-1");
    expect(result.emailEnabled).toBe(true);
    expect(result.inAppEnabled).toBe(true);
    expect(result.mutedEventTypes).toEqual([]);
  });

  it("should retrieve existing preferences from repository", async () => {
    const existing = new UserPreferences("user-1", false, true, ["alert"]);
    preferencesRepo.findByUserId.mockResolvedValue(existing);

    const result = await useCase.get("user-1");

    expect(result).toBe(existing);
  });

  it("writes only the fields given, without reading first (NOT-07)", async () => {
    const saved = new UserPreferences("user-1", false, true, ["announcement"]);
    preferencesRepo.update.mockResolvedValue(saved);

    const result = await useCase.update("user-1", {
      emailEnabled: false,
      mutedEventTypes: ["announcement"],
    });

    expect(result).toBe(saved);
    expect(preferencesRepo.update).toHaveBeenCalledWith("user-1", {
      emailEnabled: false,
      mutedEventTypes: ["announcement"],
    });
    expect(preferencesRepo.findByUserId).not.toHaveBeenCalled();
  });

  it("passes every field given, false values included", async () => {
    preferencesRepo.update.mockResolvedValue(
      UserPreferences.defaultsFor("user-1"),
    );

    await useCase.update("user-1", {
      emailEnabled: true,
      inAppEnabled: false,
      mutedEventTypes: [],
    });

    expect(preferencesRepo.update).toHaveBeenCalledWith("user-1", {
      emailEnabled: true,
      inAppEnabled: false,
      mutedEventTypes: [],
    });
  });

  it("writes nothing without any field, and answers the saved preferences", async () => {
    const existing = new UserPreferences("user-1", false, true, []);
    preferencesRepo.findByUserId.mockResolvedValue(existing);

    const result = await useCase.update("user-1", {});

    expect(result).toBe(existing);
    expect(preferencesRepo.update).not.toHaveBeenCalled();
  });

  it("refuses an empty user id", async () => {
    await expect(useCase.update("", { emailEnabled: false })).rejects.toThrow();
    expect(preferencesRepo.update).not.toHaveBeenCalled();
  });
});
