import { describe, expect, it } from "vitest";
import { UserPreferences } from "./UserPreferences.js";

describe("UserPreferences", () => {
  it("should initialize with correct default preferences", () => {
    const prefs = new UserPreferences("user-1", true, true, []);
    expect(prefs.emailEnabled).toBe(true);
    expect(prefs.inAppEnabled).toBe(true);
    expect(prefs.isMuted("event_type")).toBe(false);
  });

  it("keeps its own copy of the muted event types", () => {
    const muted = ["review_assigned"];
    const prefs = new UserPreferences("user-1", false, true, muted);
    muted.push("admin_alert");

    expect(prefs.emailEnabled).toBe(false);
    expect(prefs.mutedEventTypes).toEqual(["review_assigned"]);
    expect(prefs.isMuted("admin_alert")).toBe(false);
  });

  it("mutes the admin alerts with the former key of the settings screen (EV-99)", () => {
    const prefs = new UserPreferences("user-1", true, true, ["system_alert"]);

    expect(prefs.isMuted("admin_alert")).toBe(true);
    expect(prefs.isMuted("review_assigned")).toBe(false);
    expect(prefs.mutedEventTypes).toEqual(["system_alert"]);
  });
});
