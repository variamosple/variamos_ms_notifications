import { UserPreferences } from "../Entities/UserPreferences.js";

/** The preferences a user changes; a field left out keeps its value. */
export interface PreferencesChanges {
  emailEnabled?: boolean;
  inAppEnabled?: boolean;
  mutedEventTypes?: readonly string[];
}

export interface IUserPreferencesRepository {
  findByUserId(userId: string): Promise<UserPreferences | null>;
  // Users without saved preferences are absent from the result
  findByUserIds(userIds: string[]): Promise<UserPreferences[]>;
  // Writes only the fields given, in one statement: two changes made at the
  // same time on different fields both stay, and the first change of a user
  // creates the row with the defaults for the other fields (NOT-07).
  // Returns the preferences as saved.
  update(userId: string, changes: PreferencesChanges): Promise<UserPreferences>;
}
