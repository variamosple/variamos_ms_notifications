import {
  PostgreSqlContainer,
  type StartedPostgreSqlContainer,
} from "@testcontainers/postgresql";
import { DataSource } from "typeorm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  NOTIFICATIONS_MIGRATIONS,
  NOTIFICATIONS_MIGRATIONS_TABLE,
} from "../src/Infrastructure/Persistence/TypeORM/Migrations/index.js";
import {
  MIGRATION_LOCK_KEY,
  prepareDatabase,
  readDatabaseEnvironment,
  withMigrationLock,
} from "../src/Infrastructure/Persistence/TypeORM/prepareDatabase.js";
import { CONTAINER_HOOK_TIMEOUT_MS, POSTGRES_IMAGE } from "./postgres-image.js";

// ADM-N32: the production database says what it is, to every connection,
// and a workstation does not migrate it
describe("prepareDatabase on PostgreSQL", () => {
  let container: StartedPostgreSqlContainer;

  const connect = async (database = container.getDatabase()) => {
    const dataSource = new DataSource({
      type: "postgres",
      host: container.getHost(),
      port: container.getPort(),
      username: container.getUsername(),
      password: container.getPassword(),
      database,
      schema: "public",
      migrations: NOTIFICATIONS_MIGRATIONS,
      migrationsTableName: NOTIFICATIONS_MIGRATIONS_TABLE,
    });
    return dataSource.initialize();
  };

  const migrationCount = async (database: string) => {
    const dataSource = await connect(database);
    try {
      const [row] = await dataSource.query(
        "SELECT count(*)::int AS n FROM information_schema.tables WHERE table_name = $1",
        [NOTIFICATIONS_MIGRATIONS_TABLE],
      );
      return row.n as number;
    } finally {
      await dataSource.destroy();
    }
  };

  // Each test gets a database of its own on the server, marked as production
  // or not, and reads nothing that another test wrote: the tests run in a
  // random order (ADR-0157). A database without the setting stands for one
  // that does not say what it is (ADR-0153).
  const createDatabase = async (
    name: string,
    { marked }: { marked: boolean },
  ) => {
    const admin = await connect();
    try {
      await admin.query(`CREATE DATABASE "${name}"`);
      if (marked) {
        await admin.query(
          `ALTER DATABASE "${name}" SET variamos.environment = 'production'`,
        );
      }
    } finally {
      await admin.destroy();
    }
    return name;
  };

  const logger = () => ({ log: vi.fn(), warn: vi.fn() });
  const workstation = { NODE_ENV: "development", DATABASE_HOST: "localhost" };

  beforeAll(async () => {
    // The PostgreSQL of production (NOT-19)
    container = await new PostgreSqlContainer(POSTGRES_IMAGE).start();
  }, 120_000);

  afterAll(async () => {
    await container?.stop();
  }, CONTAINER_HOOK_TIMEOUT_MS);

  it("reads the setting of the database on a new connection", async () => {
    const dataSource = await connect(
      await createDatabase("marked_read", { marked: true }),
    );
    try {
      await expect(readDatabaseEnvironment(dataSource)).resolves.toBe(
        "production",
      );
    } finally {
      await dataSource.destroy();
    }
  });

  it("refuses to start on the marked database from a workstation, and leaves it untouched", async () => {
    const database = await createDatabase("marked_refused", { marked: true });
    const dataSource = await connect(database);
    try {
      await expect(
        prepareDatabase(dataSource, workstation, logger()),
      ).rejects.toThrow("the service does not start");
    } finally {
      await dataSource.destroy();
    }
    await expect(migrationCount(database)).resolves.toBe(0);
  });

  it("migrates it when the variable allows it", async () => {
    const database = await createDatabase("marked_migrated", { marked: true });
    const dataSource = await connect(database);
    try {
      await prepareDatabase(
        dataSource,
        { ...workstation, ALLOW_AUTOMATIC_WRITES_ON_REMOTE_DATABASE: "true" },
        logger(),
      );
    } finally {
      await dataSource.destroy();
    }
    await expect(migrationCount(database)).resolves.toBe(1);
  });

  it("refuses to start in production on a database without the setting, and leaves it untouched (ADR-0153)", async () => {
    const database = await createDatabase("unmarked", { marked: false });
    const dataSource = await connect(database);
    try {
      await expect(readDatabaseEnvironment(dataSource)).resolves.toBeNull();
      await expect(
        prepareDatabase(
          dataSource,
          { NODE_ENV: "production", DATABASE_HOST: "db" },
          logger(),
        ),
      ).rejects.toThrow(
        "NODE_ENV is production and the database does not say what it is",
      );
    } finally {
      await dataSource.destroy();
    }
    await expect(migrationCount(database)).resolves.toBe(0);
  });

  it("waits on the advisory lock without holding an idle transaction, and serializes concurrent starts", async () => {
    const database = await createDatabase("locked_migrations", {
      marked: false,
    });
    const first = await connect(database);
    const second = await connect(database);
    const blocker = await connect(database);
    try {
      const schema = "public";
      const lockRunner = blocker.createQueryRunner();
      await lockRunner.connect();
      try {
        const [{ taken }] = (await lockRunner.query(
          "SELECT pg_try_advisory_lock($1, hashtext($2)) AS taken",
          [MIGRATION_LOCK_KEY, schema],
        )) as [{ taken: boolean }];
        expect(taken).toBe(true);

        const waitLog = logger();
        const waiting = withMigrationLock(
          first,
          { schema, logger: waitLog, pollMs: 50 },
          async () => {
            const states = (await first.query(
              `SELECT state FROM pg_stat_activity
                WHERE datname = $1 AND state = 'idle in transaction'`,
              [database],
            )) as { state: string }[];
            expect(states).toEqual([]);
            return "acquired";
          },
        );

        await vi.waitFor(() => {
          expect(waitLog.log).toHaveBeenCalledWith(
            "Another instance is migrating: waiting for it to finish",
          );
        });

        await lockRunner.query("SELECT pg_advisory_unlock($1, hashtext($2))", [
          MIGRATION_LOCK_KEY,
          schema,
        ]);
        await expect(waiting).resolves.toBe("acquired");
      } finally {
        await lockRunner.release();
      }

      const logA = logger();
      const logB = logger();
      const env = { ...workstation, DATABASE_SCHEMA: schema };
      await Promise.all([
        prepareDatabase(first, env, logA),
        prepareDatabase(second, env, logB),
      ]);

      const appliedLogs = [
        ...logA.log.mock.calls.map(([msg]) => String(msg)),
        ...logB.log.mock.calls.map(([msg]) => String(msg)),
      ].filter((msg) => msg.includes("migration(s) applied"));
      expect(appliedLogs.sort((a, b) => a.localeCompare(b))).toEqual([
        "0 migration(s) applied",
        `${NOTIFICATIONS_MIGRATIONS.length} migration(s) applied`,
      ]);
    } finally {
      await blocker.destroy();
      await second.destroy();
      await first.destroy();
    }
  });
});
