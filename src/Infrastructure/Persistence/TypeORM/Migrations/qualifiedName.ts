import type { QueryRunner } from "typeorm";
import { SAFE_SQL_IDENTIFIER } from "../../../Config/env.config.js";

function assertSafeIdentifier(value: string, label: string): string {
  if (!SAFE_SQL_IDENTIFIER.test(value)) {
    throw new Error(`Invalid SQL ${label} identifier`);
  }
  return value;
}

// Migrations follow DATABASE_SCHEMA instead of naming a schema
export function qualifiedName(queryRunner: QueryRunner, name: string): string {
  const schema = assertSafeIdentifier(
    queryRunner.connection.driver.schema ?? "public",
    "schema",
  );
  return `"${schema}"."${assertSafeIdentifier(name, "object")}"`;
}
