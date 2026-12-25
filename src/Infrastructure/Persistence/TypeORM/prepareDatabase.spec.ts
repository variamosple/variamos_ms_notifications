import { describe, expect, it, vi } from "vitest";
import { migrationConnection, prepareDatabase } from "./prepareDatabase.js";

const fakeDatabase = (environment: string | null) => ({
  query: vi.fn(() => Promise.resolve([{ value: environment }])),
  runMigrations: vi.fn(() => Promise.resolve([{ name: "m1" }, { name: "m2" }])),
});

const logger = () => ({ log: vi.fn(), warn: vi.fn() });

describe("prepareDatabase", () => {
  it("applies the migrations on a local database", async () => {
    const database = fakeDatabase(null);
    const log = logger();

    await prepareDatabase(
      database as never,
      { NODE_ENV: "development", DATABASE_HOST: "localhost" },
      log,
    );

    expect(database.query).toHaveBeenCalledWith(
      "SELECT current_setting($1, true) AS value",
      ["variamos.environment"],
    );
    expect(database.runMigrations).toHaveBeenCalledOnce();
    expect(log.log).toHaveBeenCalledWith("2 migration(s) applied");
    expect(log.warn).not.toHaveBeenCalled();
  });

  it.each([
    ["development", { NODE_ENV: "development" }],
    ["absent", {}],
  ])(
    "refuses to start on the production database when NODE_ENV is %s (NOT-16)",
    async (_label, nodeEnv) => {
      const database = fakeDatabase("production");

      await expect(
        prepareDatabase(
          database as never,
          { ...nodeEnv, DATABASE_HOST: "localhost" },
          logger(),
        ),
      ).rejects.toThrow(
        /the database says it is the production database, and NODE_ENV is .*: the service does not start\. Set NODE_ENV=production in production, or ALLOW_AUTOMATIC_WRITES_ON_REMOTE_DATABASE=true on a workstation that must reach this database\.$/,
      );
      expect(database.runMigrations).not.toHaveBeenCalled();
    },
  );

  it("shows an absent NODE_ENV as an empty one", async () => {
    await expect(
      prepareDatabase(
        fakeDatabase("production") as never,
        { DATABASE_HOST: "localhost" },
        logger(),
      ),
    ).rejects.toThrow('NODE_ENV is "", not "production"');
  });

  it("starts without migrating a remote database that does not say it is production", async () => {
    const database = fakeDatabase(null);
    const log = logger();

    const decision = await prepareDatabase(
      database as never,
      { NODE_ENV: "development", DATABASE_HOST: "db.example.org" },
      log,
    );

    expect(decision.allowed).toBe(false);
    expect(log.warn).toHaveBeenCalledWith(
      expect.stringContaining(
        "the database host is not on this machine: no migration, no background job.",
      ),
    );
  });

  it("does not migrate a database on another machine", async () => {
    const database = fakeDatabase(null);

    await prepareDatabase(
      database as never,
      { NODE_ENV: "development", DATABASE_HOST: "db.example.org" },
      logger(),
    );

    expect(database.runMigrations).not.toHaveBeenCalled();
  });

  it("takes a database without host for a local one, and migrates it", async () => {
    const database = fakeDatabase(null);
    const log = logger();

    const decision = await prepareDatabase(
      database as never,
      { NODE_ENV: "development", DATABASE_HOST: "" },
      log,
    );

    expect(decision.allowed).toBe(true);
    expect(database.runMigrations).toHaveBeenCalledOnce();
    expect(log.warn).not.toHaveBeenCalled();
  });

  it.each(["production", "test"])(
    "migrates in production on a database marked %j, and says so first",
    async (environment) => {
      const database = fakeDatabase(environment);
      const log = logger();

      await prepareDatabase(
        database as never,
        { NODE_ENV: "production", DATABASE_HOST: "database" },
        log,
      );

      expect(database.runMigrations).toHaveBeenCalledOnce();
      expect(log.log.mock.calls).toEqual([
        [`the database says it is "${environment}" (variamos.environment)`],
        ["2 migration(s) applied"],
      ]);
      expect(log.warn).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["unmarked", { DATABASE_HOST: "database" }],
    [
      "unmarked even with the variable",
      {
        DATABASE_HOST: "database",
        ALLOW_AUTOMATIC_WRITES_ON_REMOTE_DATABASE: "true",
      },
    ],
  ])(
    "refuses to start in production on an %s database (ADR-0153)",
    async (_label, env) => {
      const database = fakeDatabase(null);

      await expect(
        prepareDatabase(
          database as never,
          { NODE_ENV: "production", ...env },
          logger(),
        ),
      ).rejects.toThrow(
        "NODE_ENV is production and the database does not say what it is (no variamos.environment): the service does not start. Set it on the database: 'production' on the production one, another value (development, test) on any other.",
      );
      expect(database.runMigrations).not.toHaveBeenCalled();
    },
  );

  it("names the local host it trusts before migrating (ADM-N56)", async () => {
    const log = logger();

    await prepareDatabase(
      fakeDatabase(null) as never,
      { NODE_ENV: "development", DATABASE_HOST: "db" },
      log,
    );

    expect(log.log.mock.calls[0]).toEqual([
      'the database host "db" is taken for one of this machine or of the Compose project',
    ]);
  });

  it("migrates a remote database when the variable allows it, with a warning", async () => {
    const database = fakeDatabase("production");
    const log = logger();

    await prepareDatabase(
      database as never,
      {
        NODE_ENV: "development",
        DATABASE_HOST: "localhost",
        ALLOW_AUTOMATIC_WRITES_ON_REMOTE_DATABASE: "true",
      },
      log,
    );

    expect(database.runMigrations).toHaveBeenCalledOnce();
    expect(log.warn).toHaveBeenCalledWith(
      expect.stringContaining("ALLOW_AUTOMATIC_WRITES_ON_REMOTE_DATABASE"),
    );
  });
});

describe("prepareDatabase with a migration account", () => {
  const local = { NODE_ENV: "development", DATABASE_HOST: "localhost" };
  const fakeMigration = () => ({
    initialize: vi.fn(() => Promise.resolve()),
    runMigrations: vi.fn(() => Promise.resolve([{ name: "m1" }])),
    destroy: vi.fn(() => Promise.resolve()),
  });

  it("migrates on its connection, then closes it, never on the one of the service", async () => {
    const database = fakeDatabase(null);
    const migration = fakeMigration();
    const log = logger();

    await prepareDatabase(
      database as never,
      local,
      log,
      () => migration as never,
    );

    expect(database.runMigrations).not.toHaveBeenCalled();
    expect(migration.runMigrations).toHaveBeenCalledOnce();
    expect(migration.destroy).toHaveBeenCalledOnce();
    expect(log.log).toHaveBeenCalledWith(
      "1 migration(s) applied by the migration account",
    );
  });

  it("closes the connection and does not start when a migration fails", async () => {
    const migration = fakeMigration();
    migration.runMigrations.mockRejectedValue(new Error("refused"));

    await expect(
      prepareDatabase(
        fakeDatabase(null) as never,
        local,
        logger(),
        () => migration as never,
      ),
    ).rejects.toThrow("refused");
    expect(migration.destroy).toHaveBeenCalledOnce();
  });

  it("opens no connection on a database it may not write to", async () => {
    const connect = vi.fn();

    await prepareDatabase(
      fakeDatabase(null) as never,
      { NODE_ENV: "development", DATABASE_HOST: "db.example.org" },
      logger(),
      connect,
    );

    expect(connect).not.toHaveBeenCalled();
  });

  it("makes the connection from the two variables only", () => {
    expect(migrationConnection(local)).toBeNull();
    expect(
      migrationConnection({
        ...local,
        DATABASE_MIGRATION_USERNAME: "migrator",
        DATABASE_MIGRATION_PASSWORD: "migration-password",
      }),
    ).toMatchObject({ options: { username: "migrator" } });
  });
});
