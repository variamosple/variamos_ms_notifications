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

type Migrated = Pick<DataSource, "runMigrations">;
type MigrationConnection = Migrated &
  Pick<DataSource, "initialize" | "destroy">;

/** The connection of the migration account; null when none is set (EV-69) */
export function migrationConnection(
  env: NodeJS.ProcessEnv,
): MigrationConnection | null {
  if (!env.DATABASE_MIGRATION_USERNAME) return null;
  const options = migrationOptions(readEnv(env));
  return options && new DataSource(options);
}

/**
 * Runs the migrations on the connection of the migration account, closed
 * before the service answers, or on the one of the service without it.
 */
async function applyMigrations(
  service: Migrated,
  migration: MigrationConnection | null,
): Promise<string> {
  if (!migration) {
    return `${(await service.runMigrations()).length} migration(s) applied`;
  }
  await migration.initialize();
  try {
    const applied = await migration.runMigrations();
    return `${applied.length} migration(s) applied by the migration account`;
  } finally {
    await migration.destroy();
  }
}

/**
 * Applies the migrations at start, unless the database must not be written
 * without being asked (ADM-N32): outside production, a remote database or
 * the production one reached through a tunnel.
 * It throws instead, and the service does not start, on the production
 * database outside production (NOT-16), and in production on a database
 * that does not say what it is (ADR-0153).
 * What the decision rests on is written before the migrations (ADM-N56).
 */
export async function prepareDatabase(
  dataSource: Pick<DataSource, "query" | "runMigrations">,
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
  logger.log(await applyMigrations(dataSource, connectMigration(env)));
  return decision;
}
