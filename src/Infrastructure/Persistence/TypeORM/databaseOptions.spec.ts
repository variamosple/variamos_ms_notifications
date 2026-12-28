import { describe, expect, it } from "vitest";
import { type EnvConfig, readEnv } from "../../Config/env.config.js";
import {
  databaseOptions,
  MIGRATION_POOL_SIZE,
  migrationOptions,
  SERVICE_POOL_SIZE,
} from "./databaseOptions.js";

const config = (env: Record<string, string>): EnvConfig => readEnv(env);

describe("databaseOptions", () => {
  it("connects with the validated configuration only", () => {
    expect(
      databaseOptions(
        config({
          DATABASE_HOST: "db",
          DATABASE_PORT: "5433",
          DATABASE_USERNAME: "notifications",
          DATABASE_PASSWORD: "test-password",
          DATABASE_NAME: "notifications",
          DATABASE_SCHEMA: "variamos_notifications",
        }),
      ),
    ).toMatchObject({
      type: "postgres",
      host: "db",
      port: 5433,
      username: "notifications",
      password: "test-password",
      database: "notifications",
      schema: "variamos_notifications",
      poolSize: SERVICE_POOL_SIZE,
      synchronize: false,
      migrationsRun: false,
      ssl: false,
    });
    expect(SERVICE_POOL_SIZE).toBe(6);
  });

  // No test credentials and no host written in the code (SEC-TR-15)
  it("adds no value of its own outside the defaults of the configuration", () => {
    const options = databaseOptions(config({}));

    expect(options).toMatchObject({
      port: 5432,
      schema: "variamos_notifications",
    });
    for (const key of ["host", "username", "password", "database"] as const) {
      expect(options[key]).toBeUndefined();
    }
  });

  // true: node-postgres checks the certificate, never rejectUnauthorized: false
  it("checks the server certificate with TLS", () => {
    expect(databaseOptions(config({ DATABASE_SSL: "true" })).ssl).toBe(true);
  });
});

describe("migrationOptions", () => {
  const service = {
    DATABASE_HOST: "db",
    DATABASE_USERNAME: "notifications",
    DATABASE_PASSWORD: "test-password",
    DATABASE_NAME: "notifications",
  };

  it("gives no connection without a migration account", () => {
    expect(migrationOptions(config(service))).toBeNull();
  });

  it("changes the account only: same database, schema and migrations", () => {
    const env = config({
      ...service,
      DATABASE_MIGRATION_USERNAME: "migrator",
      DATABASE_MIGRATION_PASSWORD: "migration-password",
    });

    expect(migrationOptions(env)).toEqual({
      ...databaseOptions(env),
      username: "migrator",
      password: "migration-password",
      poolSize: MIGRATION_POOL_SIZE,
    });
    expect(MIGRATION_POOL_SIZE).toBe(2);
    expect(databaseOptions(env)).toMatchObject({
      username: "notifications",
      password: "test-password",
    });
  });
});
