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
  prepareDatabase,
  readDatabaseEnvironment,
} from "../src/Infrastructure/Persistence/TypeORM/prepareDatabase.js";
import { CONTAINER_HOOK_TIMEOUT_MS, POSTGRES_IMAGE } from "./postgres-image.js";

// ADM-N32: the production database says what it is, to every connection,
// and a workstation does not migrate it
describe("prepareDatabase on PostgreSQL", () => {
  let container: StartedPostgreSqlContainer;

  // A second database of the same server carries no setting (ADR-0153)
  const UNMARKED_DATABASE = "unmarked";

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

  const migrationCount = async (database?: string) => {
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

  const logger = () => ({ log: vi.fn(), warn: vi.fn() });
  const workstation = { NODE_ENV: "development", DATABASE_HOST: "localhost" };

  beforeAll(async () => {
    // The PostgreSQL of production (NOT-19)
    container = await new PostgreSqlContainer(POSTGRES_IMAGE).start();
    const dataSource = await connect();
    await dataSource.query(
      `ALTER DATABASE "${container.getDatabase()}" SET variamos.environment = 'production'`,
    );
    await dataSource.query(`CREATE DATABASE "${UNMARKED_DATABASE}"`);
    await dataSource.destroy();
  }, 120_000);

  afterAll(async () => {
    await container?.stop();
  }, CONTAINER_HOOK_TIMEOUT_MS);

  it("reads the setting of the database on a new connection", async () => {
    const dataSource = await connect();
    try {
      await expect(readDatabaseEnvironment(dataSource)).resolves.toBe(
        "production",
      );
    } finally {
      await dataSource.destroy();
    }
  });

  it("refuses to start on the marked database from a workstation, and leaves it untouched", async () => {
    const dataSource = await connect();
    try {
      await expect(
        prepareDatabase(dataSource, workstation, logger()),
      ).rejects.toThrow("the service does not start");
    } finally {
      await dataSource.destroy();
    }
    await expect(migrationCount()).resolves.toBe(0);
  });

  it("migrates it when the variable allows it", async () => {
    const dataSource = await connect();
    try {
      await prepareDatabase(
        dataSource,
        { ...workstation, ALLOW_AUTOMATIC_WRITES_ON_REMOTE_DATABASE: "true" },
        logger(),
      );
    } finally {
      await dataSource.destroy();
    }
    await expect(migrationCount()).resolves.toBe(1);
  });

  it("refuses to start in production on a database without the setting, and leaves it untouched (ADR-0153)", async () => {
    const dataSource = await connect(UNMARKED_DATABASE);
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
    await expect(migrationCount(UNMARKED_DATABASE)).resolves.toBe(0);
  });
});
