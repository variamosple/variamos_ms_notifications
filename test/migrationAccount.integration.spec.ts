import {
  PostgreSqlContainer,
  type StartedPostgreSqlContainer,
} from "@testcontainers/postgresql";
import { DataSource } from "typeorm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { readEnv } from "../src/Infrastructure/Config/env.config.js";
import { databaseOptions } from "../src/Infrastructure/Persistence/TypeORM/databaseOptions.js";
import { DropConstantIndexes1798416000000 } from "../src/Infrastructure/Persistence/TypeORM/Migrations/1798416000000-DropConstantIndexes.js";
import {
  NOTIFICATIONS_MIGRATIONS,
  NOTIFICATIONS_MIGRATIONS_TABLE,
} from "../src/Infrastructure/Persistence/TypeORM/Migrations/index.js";
import { prepareDatabase } from "../src/Infrastructure/Persistence/TypeORM/prepareDatabase.js";
import { CONTAINER_HOOK_TIMEOUT_MS, POSTGRES_IMAGE } from "./postgres-image.js";

const PASSWORD = "throwaway";

// The accounts of production (EV-69): an owner that cannot sign in, the
// migration account that acts as it, and the account of the service, which
// has rights on the data only
describe("The migration account on PostgreSQL", () => {
  let container: StartedPostgreSqlContainer;
  let setup: DataSource;

  const logger = () => ({ log: vi.fn(), warn: vi.fn() });

  // Each test has a schema and roles of its own (random order, ADR-0157)
  const createAccounts = async (name: string) => {
    await setup.query(`
      CREATE ROLE ${name}_owner NOLOGIN;
      CREATE ROLE ${name}_migrator LOGIN PASSWORD '${PASSWORD}';
      GRANT ${name}_owner TO ${name}_migrator;
      ALTER ROLE ${name}_migrator SET role = '${name}_owner';
      CREATE ROLE ${name}_service LOGIN PASSWORD '${PASSWORD}';
      CREATE SCHEMA ${name} AUTHORIZATION ${name}_owner;
      GRANT USAGE ON SCHEMA ${name} TO ${name}_service;
      ALTER DEFAULT PRIVILEGES FOR ROLE ${name}_owner IN SCHEMA ${name}
        GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${name}_service`);
    return {
      NODE_ENV: "development",
      DATABASE_HOST: container.getHost(),
      DATABASE_PORT: String(container.getPort()),
      DATABASE_NAME: container.getDatabase(),
      DATABASE_SCHEMA: name,
      DATABASE_USERNAME: `${name}_service`,
      DATABASE_PASSWORD: PASSWORD,
      ALLOW_AUTOMATIC_WRITES_ON_REMOTE_DATABASE: "true",
    };
  };

  const withService = async (
    env: NodeJS.ProcessEnv,
    run: (service: DataSource) => Promise<void>,
  ) => {
    const service = await new DataSource(
      databaseOptions(readEnv(env)),
    ).initialize();
    try {
      await run(service);
    } finally {
      await service.destroy();
    }
  };

  beforeAll(async () => {
    container = await new PostgreSqlContainer(POSTGRES_IMAGE).start();
    setup = await new DataSource({
      type: "postgres",
      url: container.getConnectionUri(),
    }).initialize();
  }, 120_000);

  afterAll(async () => {
    await setup?.destroy();
    await container?.stop();
  }, CONTAINER_HOOK_TIMEOUT_MS);

  it("creates the tables for their owner; the service writes data and changes no structure", async () => {
    const env = {
      ...(await createAccounts("split")),
      DATABASE_MIGRATION_USERNAME: "split_migrator",
      DATABASE_MIGRATION_PASSWORD: PASSWORD,
    };

    await withService(env, async (service) => {
      const log = logger();
      await prepareDatabase(service, env, log);

      expect(log.log).toHaveBeenLastCalledWith(
        `${NOTIFICATIONS_MIGRATIONS.length} migration(s) applied by the migration account`,
      );
      expect(
        await setup.query(
          "SELECT DISTINCT tableowner FROM pg_tables WHERE schemaname = 'split'",
        ),
      ).toEqual([{ tableowner: "split_owner" }]);
      // Closed before the service answers
      expect(
        await setup.query(
          "SELECT 1 FROM pg_stat_activity WHERE usename = 'split_migrator'",
        ),
      ).toEqual([]);

      await service.query(
        "INSERT INTO split.notification_templates (key, title_template, body_template) VALUES ('k', 't', 'b')",
      );
      for (const statement of [
        "ALTER TABLE split.notifications ADD COLUMN extra text",
        "DROP TABLE split.notifications",
        "TRUNCATE split.notifications",
        "CREATE TABLE split.extra (id int)",
      ]) {
        await expect(service.query(statement)).rejects.toThrow(
          /must be owner|permission denied/,
        );
      }

      const again = logger();
      await prepareDatabase(service, env, again);
      expect(again.log).toHaveBeenLastCalledWith(
        "0 migration(s) applied by the migration account",
      );
    });
  });

  it("without the variables, migrates on the account of the service, as before", async () => {
    const env = await createAccounts("alone");
    await setup.query(
      "GRANT alone_owner TO alone_service; ALTER ROLE alone_service SET role = 'alone_owner'",
    );

    await withService(env, async (service) => {
      const log = logger();
      await prepareDatabase(service, env, log);

      expect(log.log).toHaveBeenLastCalledWith(
        `${NOTIFICATIONS_MIGRATIONS.length} migration(s) applied`,
      );
    });
  });

  it("does not start on a wrong password of the migration account", async () => {
    const env = {
      ...(await createAccounts("wrong")),
      DATABASE_MIGRATION_USERNAME: "wrong_migrator",
      DATABASE_MIGRATION_PASSWORD: "not-this-one",
    };

    await withService(env, async (service) => {
      await expect(prepareDatabase(service, env, logger())).rejects.toThrow(
        "password authentication failed",
      );
    });
  });

  it("drops the constant indexes incrementally through the migration account on an existing schema", async () => {
    const env = {
      ...(await createAccounts("upgrade")),
      DATABASE_MIGRATION_USERNAME: "upgrade_migrator",
      DATABASE_MIGRATION_PASSWORD: PASSWORD,
    };

    const previousMigrations = NOTIFICATIONS_MIGRATIONS.filter(
      (migration) => migration !== DropConstantIndexes1798416000000,
    );
    const seed = await new DataSource({
      type: "postgres",
      host: container.getHost(),
      port: container.getPort(),
      username: "upgrade_migrator",
      password: PASSWORD,
      database: container.getDatabase(),
      schema: "upgrade",
      migrations: previousMigrations,
      migrationsTableName: NOTIFICATIONS_MIGRATIONS_TABLE,
    }).initialize();
    try {
      await seed.runMigrations();
    } finally {
      await seed.destroy();
    }

    await withService(env, async (service) => {
      const log = logger();
      await prepareDatabase(service, env, log);

      expect(log.log).toHaveBeenLastCalledWith(
        "1 migration(s) applied by the migration account",
      );
      const indexes = (await setup.query(
        `SELECT indexname FROM pg_indexes
          WHERE schemaname = 'upgrade' AND tablename = 'notifications'`,
      )) as { indexname: string }[];
      const names = indexes.map((row) => row.indexname);
      expect(names).not.toContain("idx_notifications_is_read");
      expect(names).not.toContain("idx_notifications_deleted_at");
    });
  });
});
