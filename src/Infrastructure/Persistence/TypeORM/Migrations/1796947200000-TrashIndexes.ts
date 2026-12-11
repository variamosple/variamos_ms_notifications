import type { MigrationInterface, QueryRunner } from "typeorm";
import { qualifiedName } from "./qualifiedName.js";

export const PURGE_INDEX = "idx_notifications_purge";
export const TRASH_INDEX = "idx_notifications_trash";

// The indexes on deleted_at cover the rows not in the trash only: the daily
// purge (deleted_at < cutoff) read the whole table, and a user's trash was
// sorted in memory (NOT-20). Both new indexes cover the trashed rows only,
// a small share of the table. IF NOT EXISTS: a replay changes nothing.
export class TrashIndexes1796947200000 implements MigrationInterface {
  public readonly name = "TrashIndexes1796947200000";

  public async up(queryRunner: QueryRunner): Promise<void> {
    const notifications = qualifiedName(queryRunner, "notifications");
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "${PURGE_INDEX}" ON ${notifications} ("deleted_at") WHERE (deleted_at IS NOT NULL)`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "${TRASH_INDEX}" ON ${notifications} ("recipient_id", "created_at") WHERE (deleted_at IS NOT NULL)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    const schema = queryRunner.connection.driver.schema ?? "public";
    await queryRunner.query(
      `DROP INDEX IF EXISTS "${schema}"."${TRASH_INDEX}"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "${schema}"."${PURGE_INDEX}"`,
    );
  }
}
