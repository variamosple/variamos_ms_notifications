import { DataSource } from "typeorm";
import {
  ALLOW_REMOTE_WRITES_VARIABLE,
  type AutomaticWrites,
  DATABASE_ENVIRONMENT_SETTING,
  type DatabaseTarget,
  decideAutomaticWrites,
  refuseStart,
} from "../../Config/automaticWrites.js";
import { readEnv } from "../../Config/env.config.js";
import { migrationOptions } from "./databaseOptions.js";

interface StartLogger {
  log(message: string): void;
  warn(message: string): void;
}

interface LockQueryRunner {
  connect(): Promise<unknown>;
  query(sql: string, parameters?: unknown[]): Promise<unknown>;
  release(): Promise<void>;
}

/**
 * Dedicated PostgreSQL advisory lock key for notification migrations,
 * paired with hashtext(schema) so concurrent container starts on the same
 * schema serialize without blocking other services or schemas.
 */
export const MIGRATION_LOCK_KEY = 418_205;
const DEFAULT_LOCK_POLL_MS = 1000;

/** The environment the database says it is (variamos.environment), or null */
export async function readDatabaseEnvironment(
  dataSource: Pick<DataSource, "query">,
): Promise<string | null> {
  const rows: { value: string | null }[] = await dataSource.query(
    "SELECT current_setting($1, true) AS value",
    [DATABASE_ENVIRONMENT_SETTING],
  );
  return rows[0]?.value || null;
}

type Migrated = Pick<DataSource, "runMigrations"> & {
  createQueryRunner(): LockQueryRunner;
};
type MigrationConnection = Migrated &
  Pick<DataSource, "initialize" | "destroy">;

/** The connection of the migration account; null when none is set */
export function migrationConnection(
  env: NodeJS.ProcessEnv,
): MigrationConnection | null {
  if (!env.DATABASE_MIGRATION_USERNAME) return null;
  const options = migrationOptions(readEnv(env));
  return options && new DataSource(options);
}

function isLockTaken(rows: unknown): boolean {
  if (!Array.isArray(rows) || rows.length === 0) return false;
  const first: unknown = rows[0];
  return (
    typeof first === "object" &&
    first !== null &&
    Reflect.get(first, "taken") === true
  );
}

interface MigrationLockOptions {
  schema: string;
  logger: StartLogger;
  pollMs?: number;
}

/**
 * Runs `run` while holding a session-level PostgreSQL advisory lock on a
 * dedicated connection outside any transaction. This prevents concurrent
 * startups from racing on DDL while avoiding idle-in-transaction sessions.
 */
export async function withMigrationLock<T>(
  dataSource: Pick<Migrated, "createQueryRunner">,
  options: MigrationLockOptions,
  run: () => Promise<T>,
): Promise<T> {
  const { schema, logger, pollMs = DEFAULT_LOCK_POLL_MS } = options;
  const runner = dataSource.createQueryRunner();
  await runner.connect();
  let locked = false;
  try {
    for (let waiting = false; ; waiting = true) {
      const rows = await runner.query(
        "SELECT pg_try_advisory_lock($1, hashtext($2)) AS taken",
        [MIGRATION_LOCK_KEY, schema],
      );
      if (isLockTaken(rows)) {
        locked = true;
        break;
      }
      if (!waiting) {
        logger.log("Another instance is migrating: waiting for it to finish");
      }
      await new Promise((resolve) => {
        setTimeout(resolve, pollMs);
      });
    }
    return await run();
  } finally {
    if (locked) {
      await runner
        .query("SELECT pg_advisory_unlock($1, hashtext($2))", [
          MIGRATION_LOCK_KEY,
          schema,
        ])
        .catch(() => {
          logger.warn(
            "Could not explicitly release migration advisory lock; PostgreSQL releases it when the connection closes",
          );
        });
    }
    await runner.release();
  }
}

/**
 * Runs the migrations under an advisory lock on the migration account
 * connection (closed before the service listens), or on the service
 * connection when no migration account is configured.
 */
async function applyMigrations(
  service: Migrated,
  migration: MigrationConnection | null,
  schema: string,
  logger: StartLogger,
): Promise<string> {
  if (!migration) {
    const applied = await withMigrationLock(service, { schema, logger }, () =>
      service.runMigrations(),
    );
    return `${applied.length} migration(s) applied`;
  }
  await migration.initialize();
  try {
    const applied = await withMigrationLock(migration, { schema, logger }, () =>
      migration.runMigrations(),
    );
    return `${applied.length} migration(s) applied by the migration account`;
  } finally {
    await migration.destroy();
  }
}

/**
 * Applies the migrations at start, unless the database must not be written
 * without being asked: outside production, a remote database or the
 * production one reached through a tunnel.
 * It throws instead, and the service does not start, on the production
 * database outside production, and in production on a database that does
 * not say what it is.
 */
export async function prepareDatabase(
  dataSource: Pick<DataSource, "query" | "runMigrations"> &
    Pick<Migrated, "createQueryRunner">,
  env: NodeJS.ProcessEnv,
  logger: StartLogger,
  connectMigration = migrationConnection,
): Promise<AutomaticWrites> {
  const target: DatabaseTarget = {
    nodeEnv: env.NODE_ENV ?? "",
    host: env.DATABASE_HOST || "localhost",
    databaseEnvironment: await readDatabaseEnvironment(dataSource),
    allowRemote: env[ALLOW_REMOTE_WRITES_VARIABLE],
  };
  const refusal = refuseStart(target);
  if (refusal !== null) {
    throw new Error(
      `${refusal.reason}: the service does not start. ${refusal.remedy}.`,
    );
  }
  const decision = decideAutomaticWrites(target);
  if (!decision.allowed) {
    logger.warn(
      `${decision.reason}: no migration, no background job. Set ${ALLOW_REMOTE_WRITES_VARIABLE}=true to allow them.`,
    );
    return decision;
  }
  if ("warning" in decision) {
    logger.warn(decision.warning);
  } else {
    logger.log(decision.note);
  }
  const schema = env.DATABASE_SCHEMA?.trim() || "variamos_notifications";
  logger.log(
    await applyMigrations(dataSource, connectMigration(env), schema, logger),
  );
  return decision;
}
