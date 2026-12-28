import type { DataSourceOptions } from "typeorm";
import type { EnvConfig } from "../../Config/env.config.js";
import { NotificationEntity } from "./Entities/NotificationEntity.js";
import { NotificationTemplateEntity } from "./Entities/NotificationTemplateEntity.js";
import { UserPreferencesEntity } from "./Entities/UserPreferencesEntity.js";
import {
  NOTIFICATIONS_MIGRATIONS,
  NOTIFICATIONS_MIGRATIONS_TABLE,
} from "./Migrations/index.js";

/**
 * The connection, from the validated configuration only: no value written
 * here, no other variable read (SEC-TR-15, EV-45).
 */
type PostgresOptions = Extract<DataSourceOptions, { type: "postgres" }>;

/** Bounded pool size for the runtime service to fit within the shared PostgreSQL connection budget. */
export const SERVICE_POOL_SIZE = 6;

/** Two connections during startup migrations: one holds the session advisory lock, one runs DDL. */
export const MIGRATION_POOL_SIZE = 2;

export function databaseOptions(config: EnvConfig): PostgresOptions {
  return {
    type: "postgres",
    host: config.DATABASE_HOST,
    port: config.DATABASE_PORT,
    username: config.DATABASE_USERNAME,
    password: config.DATABASE_PASSWORD,
    database: config.DATABASE_NAME,
    schema: config.DATABASE_SCHEMA,
    poolSize: SERVICE_POOL_SIZE,
    entities: [
      NotificationEntity,
      NotificationTemplateEntity,
      UserPreferencesEntity,
    ],
    // The schema changes only through versioned migrations (T-07):
    // synchronize would drop the columns and indexes it does not know
    synchronize: false,
    migrations: NOTIFICATIONS_MIGRATIONS,
    migrationsTableName: NOTIFICATIONS_MIGRATIONS_TABLE,
    // Applied by prepareDatabase at start, which first checks that
    // this database may be written without being asked (ADM-N32)
    migrationsRun: false,
    // With TLS, the server certificate is checked against the authorities
    // Node trusts: a certificate it cannot check is refused (SEC-TR-15).
    // The production database does not use TLS (ssl = off).
    ssl: config.DATABASE_SSL,
  };
}

/**
 * The connection of the migrations: the same database, signed in as the
 * migration account; null when none is set. Two connections allow holding
 * the session advisory lock outside a transaction while migrations run;
 * the pool is closed before the service starts listening.
 */
export function migrationOptions(config: EnvConfig): PostgresOptions | null {
  const username = config.DATABASE_MIGRATION_USERNAME;
  if (!username) return null;
  return {
    ...databaseOptions(config),
    username,
    password: config.DATABASE_MIGRATION_PASSWORD,
    poolSize: MIGRATION_POOL_SIZE,
  };
}
