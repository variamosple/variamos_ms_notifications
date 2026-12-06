/**
 * Former preference keys, still sent by the settings screen of
 * variamos-components before its EV-99 version: "System Alerts" saved
 * system_alert, while the admin service sends admin_alert.
 */
const FORMER_KEYS: Readonly<Record<string, string>> = {
  system_alert: "admin_alert",
};

/**
 * The preferences of a user, as saved. They change only through
 * IUserPreferencesRepository.update, which writes the fields given in one
 * statement (NOT-07).
 */
export class UserPreferences {
  private readonly muted: readonly string[];

  // The muted event types are template keys (Notification.templateKey)
  constructor(
    public readonly userId: string,
    private readonly email: boolean,
    private readonly inApp: boolean,
    mutedEventTypes: readonly string[],
  ) {
    this.muted = [...mutedEventTypes];
  }

  // A user without saved preferences: every channel on, nothing muted
  public static defaultsFor(userId: string): UserPreferences {
    return new UserPreferences(userId, true, true, []);
  }

  public get emailEnabled(): boolean {
    return this.email;
  }

  public get inAppEnabled(): boolean {
    return this.inApp;
  }

  public get mutedEventTypes(): readonly string[] {
    return this.muted;
  }

  public isMuted(eventType: string): boolean {
    return this.muted.some((key) => (FORMER_KEYS[key] ?? key) === eventType);
  }
}
