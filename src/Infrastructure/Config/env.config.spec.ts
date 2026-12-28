import { afterEach, describe, expect, it, vi } from "vitest";
import {
  checkInternalToken,
  INTERNAL_TOKEN_MIN_LENGTH,
  REFUSE_WEAK_INTERNAL_TOKEN,
  REQUIRED_IN_PRODUCTION,
  readEnv,
  validateEnv,
} from "./env.config.js";

// Every variable the service reads, as the server sets them
const SERVER_ENV = {
  NODE_ENV: "production",
  PORT: "3001",
  NOTIFICATION_INTERNAL_TOKEN: "test-internal-token-of-32-characters",
  DATABASE_HOST: "db",
  DATABASE_PORT: "5433",
  DATABASE_USERNAME: "notifications",
  DATABASE_PASSWORD: "test-password",
  DATABASE_NAME: "notifications",
  DATABASE_SCHEMA: "variamos_notifications",
  DATABASE_SSL: "true",
  VARIAMOS_PUBLIC_KEY_PATH: "/mnt/app-config/jwtRS256.key.pub",
};

const stubEnv = (env: Record<string, string | undefined>) => {
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
};

describe("validateEnv", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("reads the server variables, numbers and SSL flag converted", () => {
    stubEnv(SERVER_ENV);

    expect(validateEnv()).toEqual({
      ...SERVER_ENV,
      PORT: 3001,
      DATABASE_PORT: 5433,
      DATABASE_SSL: true,
    });
  });

  it.each([
    ["false", false],
    [undefined, false],
  ])("turns DATABASE_SSL=%s into %s", (value, expected) => {
    stubEnv({ ...SERVER_ENV, DATABASE_SSL: value });

    expect(validateEnv().DATABASE_SSL).toBe(expected);
  });

  // Runs validateEnv, checks it stopped the service, returns what it logged
  const stopMessage = (refuseWeakToken?: boolean): string => {
    const exit = vi.spyOn(process, "exit").mockImplementation(() => {
      throw new Error("exit");
    });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    expect(() => validateEnv(refuseWeakToken)).toThrow("exit");
    expect(exit).toHaveBeenCalledWith(1);
    expect(error).toHaveBeenCalledWith(
      "Invalid environment variables:",
      expect.any(String),
    );
    return String(error.mock.calls[0]?.[1]);
  };

  it("stops the service on an invalid variable", () => {
    stubEnv({ ...SERVER_ENV, DATABASE_PORT: "not-a-port" });

    expect(stopMessage()).toContain("DATABASE_PORT");
  });

  // A port that is not one: refused by name and rule, never shown (EV-45)
  describe.each(["PORT", "DATABASE_PORT"])("%s", (name) => {
    it.each(["0", "-1", "3005.5", "65536", "not-a-port"])(
      "stops the service on %s",
      (value) => {
        stubEnv({ ...SERVER_ENV, [name]: value });

        const message = stopMessage();
        expect(message).toContain(name);
        expect(message).toContain("must be a whole number from 1 to 65535");
      },
    );

    it.each(["3005.5", "65536", "not-a-port"])("never shows %s", (value) => {
      stubEnv({ ...SERVER_ENV, [name]: value });

      expect(stopMessage()).not.toContain(value);
    });

    it.each(["", "  "])("takes the default on %j", (value) => {
      stubEnv({ ...SERVER_ENV, [name]: value });

      expect(validateEnv()[name as "PORT" | "DATABASE_PORT"]).toBe(
        name === "PORT" ? 3000 : 5432,
      );
    });

    it.each([
      ["1", 1],
      ["65535", 65535],
    ])("accepts %s", (value, expected) => {
      stubEnv({ ...SERVER_ENV, [name]: value });

      expect(validateEnv()[name as "PORT" | "DATABASE_PORT"]).toBe(expected);
    });
  });

  it.each([
    [undefined, "variamos_notifications"],
    ["", "variamos_notifications"],
    ["other", "other"],
    ["_custom_schema_2", "_custom_schema_2"],
  ])("reads DATABASE_SCHEMA=%j as %s", (value, expected) => {
    stubEnv({ ...SERVER_ENV, DATABASE_SCHEMA: value });

    expect(validateEnv().DATABASE_SCHEMA).toBe(expected);
  });

  it.each([
    'variamos"; DROP TABLE notifications;--',
    "1starts_with_digit",
    "has-hyphen",
    "has space",
    "a".repeat(64),
  ])(
    "stops the service on an unsafe DATABASE_SCHEMA (%j) without echoing it",
    (unsafe) => {
      stubEnv({ ...SERVER_ENV, DATABASE_SCHEMA: unsafe });

      const message = stopMessage();
      expect(message).toContain("DATABASE_SCHEMA");
      expect(message).toContain("must be a valid SQL identifier");
      expect(message).not.toContain(unsafe);
    },
  );

  describe("migration account", () => {
    const NAMES = [
      "DATABASE_MIGRATION_USERNAME",
      "DATABASE_MIGRATION_PASSWORD",
    ] as const;

    it("is read when both variables are set", () => {
      stubEnv({
        ...SERVER_ENV,
        DATABASE_MIGRATION_USERNAME: "migrator",
        DATABASE_MIGRATION_PASSWORD: "migration-password",
      });

      expect(validateEnv()).toMatchObject({
        DATABASE_USERNAME: "notifications",
        DATABASE_MIGRATION_USERNAME: "migrator",
        DATABASE_MIGRATION_PASSWORD: "migration-password",
      });
    });

    it.each([undefined, "", "  "])("is optional: both set to %j", (value) => {
      stubEnv({
        ...SERVER_ENV,
        DATABASE_MIGRATION_USERNAME: value,
        DATABASE_MIGRATION_PASSWORD: value,
      });

      const config = validateEnv();
      for (const name of NAMES) expect(config[name]).toBeUndefined();
    });

    it.each([
      [NAMES[0], NAMES[1]],
      [NAMES[1], NAMES[0]],
    ])(
      "stops the service on %s without %s, never showing it",
      (set, absent) => {
        stubEnv({ ...SERVER_ENV, [set]: "half-set-value", [absent]: "" });

        const message = stopMessage();
        expect(message).toContain(`set ${NAMES.join(" and ")} together`);
        expect(message).toContain(`at ${absent}`);
        expect(message).not.toContain("half-set-value");
      },
    );
  });

  describe("short internal token", () => {
    const shortToken = "a".repeat(INTERNAL_TOKEN_MIN_LENGTH - 1);
    const warnings = () =>
      vi.spyOn(console, "warn").mockImplementation(() => {});

    // Refused once the module secrets are renewed (ADR-0079)
    it("only warns in production, without the token or its length", () => {
      const warn = warnings();
      stubEnv({ ...SERVER_ENV, NOTIFICATION_INTERNAL_TOKEN: shortToken });

      expect(validateEnv().NOTIFICATION_INTERNAL_TOKEN).toBe(shortToken);
      expect(warn).toHaveBeenCalledExactlyOnceWith(
        "NOTIFICATION_INTERNAL_TOKEN is shorter than 32 characters: it will be refused once renewed",
      );
      expect(String(warn.mock.calls[0]?.[0])).not.toContain(shortToken);
      expect(String(warn.mock.calls[0]?.[0])).not.toContain("31");
    });

    it("does not warn outside production", () => {
      const warn = warnings();
      stubEnv({
        ...SERVER_ENV,
        NODE_ENV: "development",
        NOTIFICATION_INTERNAL_TOKEN: shortToken,
      });

      validateEnv();
      expect(warn).not.toHaveBeenCalled();
    });

    it(`does not warn from ${INTERNAL_TOKEN_MIN_LENGTH.toString()} characters`, () => {
      const warn = warnings();
      stubEnv({
        ...SERVER_ENV,
        NOTIFICATION_INTERNAL_TOKEN: "a".repeat(INTERNAL_TOKEN_MIN_LENGTH),
      });

      validateEnv();
      expect(warn).not.toHaveBeenCalled();
    });

    it.each([
      ["a space after", `${"a".repeat(INTERNAL_TOKEN_MIN_LENGTH)} `],
      ["a space before", ` ${"a".repeat(INTERNAL_TOKEN_MIN_LENGTH)}`],
      ["a new line after", `${"a".repeat(INTERNAL_TOKEN_MIN_LENGTH)}\n`],
    ])("warns on a token with %s, kept as it is written", (_case, token) => {
      const warn = warnings();
      stubEnv({ ...SERVER_ENV, NOTIFICATION_INTERNAL_TOKEN: token });

      expect(validateEnv().NOTIFICATION_INTERNAL_TOKEN).toBe(token);
      expect(warn).toHaveBeenCalledExactlyOnceWith(
        "NOTIFICATION_INTERNAL_TOKEN starts or ends with a space, which an HTTP header loses: it will be refused once renewed",
      );
    });

    it("warns on spaces outside production too", () => {
      const warn = warnings();
      stubEnv({
        ...SERVER_ENV,
        NODE_ENV: "development",
        NOTIFICATION_INTERNAL_TOKEN: " dev-token ",
      });

      validateEnv();
      expect(warn).toHaveBeenCalledExactlyOnceWith(
        "NOTIFICATION_INTERNAL_TOKEN starts or ends with a space, which an HTTP header loses",
      );
    });

    it("gives both problems of a short token with spaces", () => {
      expect(
        checkInternalToken({
          NODE_ENV: "production",
          NOTIFICATION_INTERNAL_TOKEN: ` ${shortToken} `,
        }).warnings,
      ).toHaveLength(2);
    });
  });

  // Written now, turned on once the token is renewed (EV-152, NOT-13)
  describe("refusal of a weak internal token", () => {
    it("is off until the internal token is renewed", () => {
      expect(REFUSE_WEAK_INTERNAL_TOKEN).toBe(false);
    });

    it.each([
      ["short", "a".repeat(INTERNAL_TOKEN_MIN_LENGTH - 1)],
      ["with spaces", ` ${"a".repeat(INTERNAL_TOKEN_MIN_LENGTH)} `],
    ])(
      "stops the service in production on a %s token, once on",
      (_case, token) => {
        stubEnv({ ...SERVER_ENV, NOTIFICATION_INTERNAL_TOKEN: token });

        const message = stopMessage(true);

        expect(message).toContain("NOTIFICATION_INTERNAL_TOKEN");
        expect(message).not.toContain(token.trim());
        expect(message).not.toContain(String(token.trim().length));
      },
    );

    it("gives each problem as an error, with no warning, once on", () => {
      const shortToken = "a".repeat(INTERNAL_TOKEN_MIN_LENGTH - 1);
      expect(
        checkInternalToken(
          {
            NODE_ENV: "production",
            NOTIFICATION_INTERNAL_TOKEN: ` ${shortToken} `,
          },
          true,
        ),
      ).toEqual({
        errors: [
          "NOTIFICATION_INTERNAL_TOKEN starts or ends with a space, which an HTTP header loses",
          `NOTIFICATION_INTERNAL_TOKEN is shorter than ${INTERNAL_TOKEN_MIN_LENGTH.toString()} characters`,
        ],
        warnings: [],
      });
      stubEnv({
        ...SERVER_ENV,
        NOTIFICATION_INTERNAL_TOKEN: ` ${shortToken} `,
      });
      expect(stopMessage(true)).toContain("loses; NOTIFICATION_INTERNAL_TOKEN");
    });

    it("starts in production on a good token, once on", () => {
      stubEnv(SERVER_ENV);

      expect(validateEnv(true)).toMatchObject({ NODE_ENV: "production" });
    });

    it("only warns outside production, once on", () => {
      expect(
        checkInternalToken(
          { NODE_ENV: "development", NOTIFICATION_INTERNAL_TOKEN: " short " },
          true,
        ),
      ).toEqual({
        errors: [],
        warnings: [
          "NOTIFICATION_INTERNAL_TOKEN starts or ends with a space, which an HTTP header loses",
        ],
      });
    });

    it("says nothing of an absent token: the required check does", () => {
      expect(
        checkInternalToken({
          NODE_ENV: "production",
          NOTIFICATION_INTERNAL_TOKEN: "  ",
        }),
      ).toEqual({ errors: [], warnings: [] });
    });
  });

  it.each(REQUIRED_IN_PRODUCTION)(
    "stops the service in production without %s",
    (name) => {
      stubEnv({ ...SERVER_ENV, [name]: " " });

      expect(stopMessage()).toContain(`${name} is required in production`);
      // The message names the variable where it lies, never its value
      expect(stopMessage()).toContain(`→ at ${name}`);
    },
  );

  it("starts outside production without the secrets", () => {
    stubEnv({
      NODE_ENV: "development",
      ...Object.fromEntries(
        REQUIRED_IN_PRODUCTION.map((name) => [name, undefined]),
      ),
    });

    expect(validateEnv()).toMatchObject({ NODE_ENV: "development" });
  });

  describe("readEnv", () => {
    it("reads the configuration validateEnv checked", () => {
      expect(readEnv(SERVER_ENV)).toEqual({
        ...SERVER_ENV,
        PORT: 3001,
        DATABASE_PORT: 5433,
        DATABASE_SSL: true,
      });
    });

    it("throws on an invalid configuration, without stopping", () => {
      expect(() => readEnv({ ...SERVER_ENV, PORT: "0" })).toThrow(
        "must be a whole number from 1 to 65535",
      );
    });
  });
});
