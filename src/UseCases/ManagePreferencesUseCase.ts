import { UserPreferences } from "../Domain/Entities/UserPreferences.js";
import { requireRecipient } from "../Domain/Errors/NotificationErrors.js";
import type {
  IUserPreferencesRepository,
  PreferencesChanges,
} from "../Domain/Repositories/IUserPreferencesRepository.js";

export interface UpdatePreferencesInput {
  emailEnabled?: boolean;
  inAppEnabled?: boolean;
  mutedEventTypes?: string[];
}

export class ManagePreferencesUseCase {
  constructor(private readonly preferencesRepo: IUserPreferencesRepository) {}

  public async get(userId: string): Promise<UserPreferences> {
    const recipientId = requireRecipient(userId);
    const preferences = await this.preferencesRepo.findByUserId(recipientId);
    if (!preferences) {
      return UserPreferences.defaultsFor(recipientId);
    }
    return preferences;
  }

  /**
   * Saves only the fields given: the repository writes them in one
   * statement, so that two changes sent at the same time both stay (NOT-07).
   * Without any field, nothing is written.
   */
  public async update(
    userId: string,
    input: UpdatePreferencesInput,
  ): Promise<UserPreferences> {
    const recipientId = requireRecipient(userId);
    const changes: PreferencesChanges = {
      ...(input.emailEnabled !== undefined && {
        emailEnabled: input.emailEnabled,
      }),
      ...(input.inAppEnabled !== undefined && {
        inAppEnabled: input.inAppEnabled,
      }),
      ...(input.mutedEventTypes !== undefined && {
        mutedEventTypes: [...input.mutedEventTypes],
      }),
    };
    if (Object.keys(changes).length === 0) {
      return await this.get(recipientId);
    }
    return await this.preferencesRepo.update(recipientId, changes);
  }
}
