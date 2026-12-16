import { describe, expect, it } from "vitest";
import {
  type DatabaseTarget,
  decideAutomaticWrites,
  isLocalDatabaseHost,
  refuseStart,
} from "./automaticWrites.js";

describe("isLocalDatabaseHost", () => {
  it.each([
    "localhost",
    "LOCALHOST",
    "db.localhost",
    "127.0.0.1",
    "127.1.2.3",
    "::1",
    "[::1]",
    "db",
    "postgres",
    "database",
    "host.docker.internal",
    "HOST.DOCKER.INTERNAL",
    "host.containers.internal",
    "",
    " 127.0.0.1 ",
  ])(
    "takes %s for a database of this machine or of the Compose project",
    (host) => {
      expect(isLocalDatabaseHost(host)).toBe(true);
    },
  );

  it.each([
    "10.0.0.5",
    "192.168.1.20",
    "203.0.113.7",
    "2001:db8::1",
    "db.example.org",
    "my-db.rds.amazonaws.com",
    "ip-10-0-0-5.ec2.internal",
    "db.docker.internal.example.org",
    "[2001:db8::1]",
  ])("takes %s for a remote database", (host) => {
    expect(isLocalDatabaseHost(host)).toBe(false);
  });
});

describe("decideAutomaticWrites", () => {
  const workstation: DatabaseTarget = {
    nodeEnv: "development",
    host: "localhost",
    databaseEnvironment: null,
    allowRemote: undefined,
  };

  it("lets a workstation write to its own database, and names its host", () => {
    expect(decideAutomaticWrites(workstation)).toEqual({
      allowed: true,
      note: 'the database host "localhost" is taken for one of this machine or of the Compose project',
    });
  });

  it("takes a name without a dot for a Compose service, and names it (ADM-N56)", () => {
    expect(decideAutomaticWrites({ ...workstation, host: "db" })).toEqual({
      allowed: true,
      note: 'the database host "db" is taken for one of this machine or of the Compose project',
    });
  });

  it("refuses the production database reached through a tunnel", () => {
    expect(
      decideAutomaticWrites({
        ...workstation,
        databaseEnvironment: "production",
      }),
    ).toEqual({
      allowed: false,
      reason: "the database says it is the production database",
    });
  });

  it("refuses a database on another machine", () => {
    expect(
      decideAutomaticWrites({ ...workstation, host: "db.example.org" }),
    ).toEqual({
      allowed: false,
      reason: "the database host is not on this machine",
    });
  });

  it.each(["test", ""])(
    "refuses the remote database when NODE_ENV is %j",
    (nodeEnv) => {
      expect(
        decideAutomaticWrites({
          ...workstation,
          nodeEnv,
          databaseEnvironment: "production",
        }).allowed,
      ).toBe(false);
    },
  );

  it.each(["false", "1", "yes", ""])(
    "keeps refusing when the variable is %j instead of true",
    (allowRemote) => {
      expect(
        decideAutomaticWrites({
          ...workstation,
          host: "db.example.org",
          allowRemote,
        }).allowed,
      ).toBe(false);
    },
  );

  it("lets the explicit variable allow it, with a warning", () => {
    const decision = decideAutomaticWrites({
      ...workstation,
      databaseEnvironment: "production",
      allowRemote: "true",
    });
    expect(decision).toMatchObject({ allowed: true });
    expect(decision).toHaveProperty(
      "warning",
      expect.stringContaining("ALLOW_AUTOMATIC_WRITES_ON_REMOTE_DATABASE"),
    );
  });

  it("lets production write to the database that says it is production, and says so", () => {
    expect(
      decideAutomaticWrites({
        nodeEnv: "production",
        host: "db.example.org",
        databaseEnvironment: "production",
        allowRemote: undefined,
      }),
    ).toEqual({
      allowed: true,
      note: 'the database says it is "production" (variamos.environment)',
    });
  });

  it.each(["development", "test"])(
    "lets production write to a database marked %j, and says so (ADR-0153)",
    (databaseEnvironment) => {
      expect(
        decideAutomaticWrites({
          nodeEnv: "production",
          host: "db",
          databaseEnvironment,
          allowRemote: undefined,
        }),
      ).toEqual({
        allowed: true,
        note: `the database says it is "${databaseEnvironment}" (variamos.environment)`,
      });
    },
  );

  it("lets a local database marked for another environment be written", () => {
    expect(
      decideAutomaticWrites({ ...workstation, databaseEnvironment: "kit" }),
    ).toMatchObject({ allowed: true });
  });
});

describe("refuseStart", () => {
  const marked: DatabaseTarget = {
    nodeEnv: "development",
    host: "localhost",
    databaseEnvironment: "production",
    allowRemote: undefined,
  };

  it.each(["development", "test", ""])(
    "refuses the production database when NODE_ENV is %j (NOT-16)",
    (nodeEnv) => {
      expect(refuseStart({ ...marked, nodeEnv })).toEqual({
        reason: `the database says it is the production database, and NODE_ENV is ${JSON.stringify(nodeEnv)}, not "production"`,
        remedy:
          "Set NODE_ENV=production in production, or ALLOW_AUTOMATIC_WRITES_ON_REMOTE_DATABASE=true on a workstation that must reach this database",
      });
    },
  );

  it("refuses it on a remote host too", () => {
    expect(refuseStart({ ...marked, host: "db.example.org" })).not.toBeNull();
  });

  it("lets production start on its database", () => {
    expect(refuseStart({ ...marked, nodeEnv: "production" })).toBeNull();
  });

  it("lets the explicit variable start a workstation on it", () => {
    expect(refuseStart({ ...marked, allowRemote: "true" })).toBeNull();
  });

  it.each(["false", "1", ""])(
    "keeps refusing when the variable is %j instead of true",
    (allowRemote) => {
      expect(refuseStart({ ...marked, allowRemote })).not.toBeNull();
    },
  );

  it.each([null, "kit", "staging"])(
    "lets a database that does not say production start outside production (%j)",
    (databaseEnvironment) => {
      expect(
        refuseStart({ ...marked, host: "db.example.org", databaseEnvironment }),
      ).toBeNull();
    },
  );

  describe("in production (ADR-0153)", () => {
    const production: DatabaseTarget = {
      nodeEnv: "production",
      host: "db",
      databaseEnvironment: null,
      allowRemote: undefined,
    };

    it.each([
      ["local", "db"],
      ["remote", "db.example.org"],
    ])("refuses a %s database that does not say what it is", (_label, host) => {
      expect(refuseStart({ ...production, host })).toEqual({
        reason:
          "NODE_ENV is production and the database does not say what it is (no variamos.environment)",
        remedy:
          "Set it on the database: 'production' on the production one, another value (development, test) on any other",
      });
    });

    it("takes an empty setting for no setting", () => {
      expect(
        refuseStart({ ...production, databaseEnvironment: "" }),
      ).not.toBeNull();
    });

    it("keeps refusing when the variable allows remote writes", () => {
      expect(
        refuseStart({ ...production, allowRemote: "true" }),
      ).not.toBeNull();
    });

    it.each(["production", "development", "test"])(
      "lets it start on a database that says it is %j",
      (databaseEnvironment) => {
        expect(refuseStart({ ...production, databaseEnvironment })).toBeNull();
      },
    );
  });
});
