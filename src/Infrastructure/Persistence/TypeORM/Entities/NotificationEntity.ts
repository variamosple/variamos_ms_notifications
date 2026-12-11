import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryColumn,
} from "typeorm";
import { JsonValue } from "../../../../Domain/Entities/JsonValue.js";

@Entity({ name: "notifications" })
// Names and indexes as production holds them: the schema builder must find
// nothing to change (test/migrations.integration.spec.ts)
@Index("idx_notifications_recipient", ["recipientId"])
@Index("idx_notifications_template_key", ["templateKey"])
@Index("idx_notifications_is_read", ["isRead"], { where: "(is_read = false)" })
@Index("idx_notifications_deleted_at", ["deletedAt"], {
  where: "(deleted_at IS NULL)",
})
// The inbox, newest first (migration InboxIndex1793577600000, EV-101)
@Index("idx_notifications_inbox", ["recipientId", "createdAt"], {
  where: "(deleted_at IS NULL)",
})
// One notification per send key and recipient (migration
// NotificationEventId1794268800000, EV-99)
@Index("idx_notifications_event_recipient", ["eventId", "recipientId"], {
  unique: true,
  where: "(event_id IS NOT NULL)",
})
// The purge and the trash, trashed rows only (migration
// TrashIndexes1796947200000, NOT-20)
@Index("idx_notifications_purge", ["deletedAt"], {
  where: "(deleted_at IS NOT NULL)",
})
@Index("idx_notifications_trash", ["recipientId", "createdAt"], {
  where: "(deleted_at IS NOT NULL)",
})
export class NotificationEntity {
  @PrimaryColumn({
    type: "uuid",
    primaryKeyConstraintName: "notifications_pkey",
  })
  id!: string;

  @Column({ name: "recipient_id", type: "varchar", length: 100 })
  recipientId!: string;

  @Column({ name: "actor_id", type: "varchar", length: 100, nullable: true })
  actorId!: string | null;

  @Column({ name: "template_key", type: "varchar", length: 100 })
  templateKey!: string;

  @Column({ type: "jsonb", default: {} })
  variables!: Record<string, JsonValue>;

  @Column({ type: "jsonb", default: {} })
  metadata!: Record<string, JsonValue>;

  @Column({ name: "is_read", type: "boolean", default: false })
  isRead!: boolean;

  @Column({
    name: "read_at",
    type: "timestamp with time zone",
    nullable: true,
  })
  readAt!: Date | null;

  @CreateDateColumn({ name: "created_at", type: "timestamp with time zone" })
  createdAt!: Date;

  @Column({
    name: "deleted_at",
    type: "timestamp with time zone",
    nullable: true,
  })
  deletedAt!: Date | null;

  @Column({ name: "event_id", type: "varchar", length: 128, nullable: true })
  eventId!: string | null;
}
