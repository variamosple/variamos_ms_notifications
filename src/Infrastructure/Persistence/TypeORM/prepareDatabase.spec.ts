import { describe, expect, it, vi } from "vitest";
import {
  MIGRATION_LOCK_KEY,
  migrationConnection,
  prepareDatabase,
  withMigrationLock,
} from "./prepareDatabase.js";

const fakeRunner = () => ({
  connect: vi.fn(() => Promise.resolve()),
  query: vi.fn<() => Promise<unknown>>(() =>
    Promise.resolve([{ taken: true }]),
  ),
  release: vi.fn(() => Promise.resolve()),
});

const fakeDatabase = (environment: string | null) => ({
  query: vi.fn(() => Promise.resolve([{ value: environment }])),
  runMigrations: vi.fn(() => Promise.resolve([{ name: "m1" }, { name: "m2" }])),
  createQueryRunner: vi.fn(() => fakeRunner()),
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
    createQueryRunner: vi.fn(() => fakeRunner()),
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

describe("withMigrationLock", () => {
  it("waits until the advisory lock is free, runs once, then unlocks and releases", async () => {
    const runner = fakeRunner();
    runner.query
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ taken: false }])
      .mockResolvedValueOnce([{ taken: true }])
      .mockResolvedValueOnce([{ pg_advisory_unlock: true }]);
    const log = logger();
    const run = vi.fn(() => Promise.resolve("done"));

    const result = await withMigrationLock(
      { createQueryRunner: () => runner },
      { schema: "variamos_notifications", logger: log, pollMs: 1 },
      run,
    );

    expect(result).toBe("done");
    expect(runner.connect).toHaveBeenCalledOnce();
    expect(run).toHaveBeenCalledOnce();
    expect(log.log).toHaveBeenCalledExactlyOnceWith(
      "Another instance is migrating: waiting for it to finish",
    );
    expect(runner.query).toHaveBeenLastCalledWith(
      "SELECT pg_advisory_unlock($1, hashtext($2))",
      [MIGRATION_LOCK_KEY, "variamos_notifications"],
    );
    expect(runner.release).toHaveBeenCalledOnce();
  });

  it("unlocks and releases the connection when the migration callback throws", async () => {
    const runner = fakeRunner();
    const run = vi.fn(() => Promise.reject(new Error("ddl failed")));

    await expect(
      withMigrationLock(
        { createQueryRunner: () => runner },
        { schema: "variamos_notifications", logger: logger(), pollMs: 1 },
        run,
      ),
    ).rejects.toThrow("ddl failed");

    expect(runner.query).toHaveBeenCalledWith(
      "SELECT pg_advisory_unlock($1, hashtext($2))",
      [MIGRATION_LOCK_KEY, "variamos_notifications"],
    );
    expect(runner.release).toHaveBeenCalledOnce();
  });

  it("releases the connection without unlocking when acquiring the lock throws", async () => {
    const runner = fakeRunner();
    runner.query.mockRejectedValueOnce(new Error("connection lost"));

    await expect(
      withMigrationLock(
        { createQueryRunner: () => runner },
        { schema: "variamos_notifications", logger: logger(), pollMs: 1 },
        () => Promise.resolve(),
      ),
    ).rejects.toThrow("connection lost");

    expect(runner.query).toHaveBeenCalledTimes(1);
    expect(runner.release).toHaveBeenCalledOnce();
  });

  it("warns on unlock failure after a connection drop and still releases", async () => {
    const runner = fakeRunner();
    runner.query
      .mockResolvedValueOnce([{ taken: true }])
      .mockRejectedValueOnce(new Error("socket closed"));
    const log = logger();

    await expect(
      withMigrationLock(
        { createQueryRunner: () => runner },
        { schema: "variamos_notifications", logger: log, pollMs: 1 },
        () => Promise.resolve("ok"),
      ),
    ).resolves.toBe("ok");

    expect(log.warn).toHaveBeenCalledWith(
      expect.stringContaining("advisory lock"),
    );
    expect(runner.release).toHaveBeenCalledOnce();
  });
});
