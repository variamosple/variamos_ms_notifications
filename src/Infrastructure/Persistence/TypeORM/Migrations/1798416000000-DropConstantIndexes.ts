import type { MigrationInterface, QueryRunner } from "typeorm";
import { qualifiedName } from "./qualifiedName.js";

export const IS_READ_CONSTANT_INDEX = "idx_notifications_is_read";
export const DELETED_AT_CONSTANT_INDEX = "idx_notifications_deleted_at";

// Both partial indexes indexed a single constant key (is_read = false,
// deleted_at IS NULL) without recipient_id; every repository query filters
// by recipient_id and is already served by idx_notifications_recipient or
// idx_notifications_inbox.
export class DropConstantIndexes1798416000000 implements MigrationInterface {
  public readonly name = "DropConstantIndexes1798416000000";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS ${qualifiedName(queryRunner, IS_READ_CONSTANT_INDEX)}`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS ${qualifiedName(queryRunner, DELETED_AT_CONSTANT_INDEX)}`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    const notifications = qualifiedName(queryRunner, "notifications");
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "${IS_READ_CONSTANT_INDEX}" ON ${notifications} ("is_read") WHERE (is_read = false)`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "${DELETED_AT_CONSTANT_INDEX}" ON ${notifications} ("deleted_at") WHERE (deleted_at IS NULL)`,
    );
  }
}
