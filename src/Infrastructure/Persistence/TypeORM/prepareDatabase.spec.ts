import { describe, expect, it, vi } from "vitest";
import { prepareDatabase } from "./prepareDatabase.js";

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
        /the database says it is the production database, and NODE_ENV is .*: the service does not start/,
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

  it("migrates in production, whatever the database says", async () => {
    const database = fakeDatabase("production");

    await prepareDatabase(
      database as never,
      { NODE_ENV: "production", DATABASE_HOST: "database" },
      logger(),
    );

    expect(database.runMigrations).toHaveBeenCalledOnce();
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
