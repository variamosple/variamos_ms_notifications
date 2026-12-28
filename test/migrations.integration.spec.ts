import { readFileSync } from "node:fs";
import {
  PostgreSqlContainer,
  StartedPostgreSqlContainer,
} from "@testcontainers/postgresql";
import {
  DataSource,
  DataSourceOptions,
  MigrationInterface,
  QueryRunner,
} from "typeorm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NotificationEntity } from "../src/Infrastructure/Persistence/TypeORM/Entities/NotificationEntity.js";
import { NotificationTemplateEntity } from "../src/Infrastructure/Persistence/TypeORM/Entities/NotificationTemplateEntity.js";
import { UserPreferencesEntity } from "../src/Infrastructure/Persistence/TypeORM/Entities/UserPreferencesEntity.js";
import { INBOX_INDEX } from "../src/Infrastructure/Persistence/TypeORM/Migrations/1793577600000-InboxIndex.js";
import { EVENT_RECIPIENT_INDEX } from "../src/Infrastructure/Persistence/TypeORM/Migrations/1794268800000-NotificationEventId.js";
import { PLATFORM_TEMPLATES } from "../src/Infrastructure/Persistence/TypeORM/Migrations/1794268800001-NotificationTemplates.js";
import {
  PURGE_INDEX,
  TRASH_INDEX,
  TrashIndexes1796947200000,
} from "../src/Infrastructure/Persistence/TypeORM/Migrations/1796947200000-TrashIndexes.js";
import {
  DELETED_AT_CONSTANT_INDEX,
  DropConstantIndexes1798416000000,
  IS_READ_CONSTANT_INDEX,
} from "../src/Infrastructure/Persistence/TypeORM/Migrations/1798416000000-DropConstantIndexes.js";
import {
  NOTIFICATIONS_MIGRATIONS,
  NOTIFICATIONS_MIGRATIONS_TABLE,
} from "../src/Infrastructure/Persistence/TypeORM/Migrations/index.js";
import { qualifiedName } from "../src/Infrastructure/Persistence/TypeORM/Migrations/qualifiedName.js";
import { CONTAINER_HOOK_TIMEOUT_MS, POSTGRES_IMAGE } from "./postgres-image.js";

const ENTITIES = [
  NotificationEntity,
  NotificationTemplateEntity,
  UserPreferencesEntity,
];

// Production before T-07: tables created by hand, no migrations table
const productionSchema = (schema: string) =>
  readFileSync(
    new URL("./fixtures/production-schema-2026-10-18.sql", import.meta.url),
    "utf8",
  ).replaceAll("variamos.", `"${schema}".`);

// Production after EV-142 P1, with its four migrations (NOT-15)
const productionSchemaAfterP1 = (schema: string) =>
  readFileSync(
    new URL("./fixtures/production-schema-2026-12-11.sql", import.meta.url),
    "utf8",
  ).replaceAll("variamos_notifications.", `"${schema}".`);

// Production today: after TrashIndexes, on PostgreSQL 18.7 (ADR-0049)
const productionSchemaToday = (schema: string) =>
  readFileSync(
    new URL("./fixtures/production-schema-2026-12-13.sql", import.meta.url),
    "utf8",
  ).replaceAll("variamos_notifications.", `"${schema}".`);

describe("Schema migrations (Integration)", () => {
  let container: StartedPostgreSqlContainer;
  const open: DataSource[] = [];

  const connect = async (
    schema: string,
    extra: Partial<DataSourceOptions> = {},
  ) => {
    const dataSource = new DataSource({
      type: "postgres",
      host: container.getHost(),
      port: container.getPort(),
      username: container.getUsername(),
      password: container.getPassword(),
      database: container.getDatabase(),
      schema,
      entities: ENTITIES,
      migrations: NOTIFICATIONS_MIGRATIONS,
      migrationsTableName: NOTIFICATIONS_MIGRATIONS_TABLE,
      ...extra,
    } as DataSourceOptions);
    await dataSource.initialize();
    open.push(dataSource);
    return dataSource;
  };

  // What synchronize would still change: nothing when migrations match the entities
  const pendingSchemaChanges = async (dataSource: DataSource) =>
    (await dataSource.driver.createSchemaBuilder().log()).upQueries.map(
      (q) => q.query,
    );

  const tablesOf = async (dataSource: DataSource, schema: string) =>
    (
      await dataSource.query(
        "SELECT table_name FROM information_schema.tables WHERE table_schema = $1 ORDER BY 1",
        [schema],
      )
    ).map((row: { table_name: string }) => row.table_name);

  // Columns, constraints and indexes, with the schema name left out
  const structureOf = async (dataSource: DataSource, schema: string) => ({
    columns: await dataSource.query(
      `SELECT table_name, column_name, data_type, udt_name, character_maximum_length,
              is_nullable, column_default
         FROM information_schema.columns WHERE table_schema = $1 AND table_name <> $2
        ORDER BY table_name, column_name`,
      [schema, NOTIFICATIONS_MIGRATIONS_TABLE],
    ),
    constraints: await dataSource
      .query(
        `SELECT conrelid::regclass::text AS on_table, conname, pg_get_constraintdef(oid) AS def
           FROM pg_constraint WHERE connamespace = $1::regnamespace
            AND conrelid <> coalesce(to_regclass(format('%I.%I', $1::text, $2::text)), 0)
          ORDER BY conname`,
        [schema, NOTIFICATIONS_MIGRATIONS_TABLE],
      )
      .then((rows: { on_table: string }[]) =>
        rows.map((row) => ({
          ...row,
          on_table: row.on_table.replace(/^.*\./, ""),
        })),
      ),
    indexes: await dataSource.query(
      `SELECT indexname, replace(indexdef, $1 || '.', '') AS def
         FROM pg_indexes WHERE schemaname = $2 AND tablename <> $3 ORDER BY indexname`,
      [schema, schema, NOTIFICATIONS_MIGRATIONS_TABLE],
    ),
  });

  // Each test builds the schemas it reads, under names of its own, and reads
  // nothing that another test left: the tests run in a random order
  // (ADR-0157)
  const createSchema = async (schema: string) => {
    const admin = await connect("public", { migrations: [] });
    await admin.query(`CREATE SCHEMA "${schema}"`);
    await admin.destroy();
  };

  // A new database: an empty schema, then every migration
  const newDatabase = async (schema: string) => {
    await createSchema(schema);
    const dataSource = await connect(schema);
    await dataSource.runMigrations();
    return dataSource;
  };

  // A schema of production, loaded from its dump, before any migration runs;
  // the caller closes the connection it gets
  const loadProduction = async (
    schema: string,
    dump: (schema: string) => string,
  ) => {
    await createSchema(schema);
    const before = await connect(schema, { migrations: [] });
    await before.query(dump(schema));
    return before;
  };

  beforeAll(async () => {
    // The PostgreSQL of production (NOT-19)
    container = await new PostgreSqlContainer(POSTGRES_IMAGE).start();
  }, 60000);

  afterAll(async () => {
    for (const dataSource of open) {
      if (dataSource.isInitialized) await dataSource.destroy();
    }
    await container?.stop();
  }, CONTAINER_HOOK_TIMEOUT_MS);

  it("creates the tables of an empty schema exactly as the entities describe them", async () => {
    await createSchema("created");
    const dataSource = await connect("created");

    const applied = await dataSource.runMigrations();

    expect(applied.map((m) => m.name)).toEqual([
      "Baseline1792281600000",
      "InboxIndex1793577600000",
      "NotificationEventId1794268800000",
      "NotificationTemplates1794268800001",
      "TrashIndexes1796947200000",
      "DropConstantIndexes1798416000000",
    ]);
    expect(await pendingSchemaChanges(dataSource)).toEqual([]);
    expect(await tablesOf(dataSource, "created")).toEqual([
      "notification_templates",
      "notifications",
      "notifications_migrations",
      "user_preferences",
    ]);
    // A new database accepts the sends of the platform (EV-99)
    expect(
      await dataSource.query(
        'SELECT "key" FROM "created"."notification_templates" ORDER BY 1',
      ),
    ).toEqual(
      PLATFORM_TEMPLATES.map((t) => ({ key: t.key })).sort((a, b) =>
        a.key.localeCompare(b.key),
      ),
    );
  });

  it("leaves the production tables and their rows untouched", async () => {
    const before = await loadProduction("legacy", productionSchema);
    await before.query(
      `INSERT INTO "legacy"."notifications" ("id", "recipient_id", "template_key", "variables")
       VALUES ('7d0f3e1c-3f43-4f7e-9d54-4b8f0a6a7d11', 'user-1', 'welcome', '{"name":"Ada"}')`,
    );
    await before.query(
      `INSERT INTO "legacy"."user_preferences" ("user_id", "muted_event_types") VALUES ('user-1', '{bug}')`,
    );
    // A template made by hand in production, with its own texts
    await before.query(
      `INSERT INTO "legacy"."notification_templates" ("key", "title_template", "body_template") VALUES ('admin_alert', 'Alert: {{title}}', '{{body}}')`,
    );
    const structureBefore = await structureOf(before, "legacy");
    await before.destroy();

    const dataSource = await connect("legacy");
    expect(await dataSource.runMigrations()).toHaveLength(
      NOTIFICATIONS_MIGRATIONS.length,
    );

    // The same tables and rows; only the inbox index, the send key column
    // and its index, and the indexes of the trash are new, and the two
    // constant partial indexes are dropped
    const added = [
      INBOX_INDEX,
      EVENT_RECIPIENT_INDEX,
      PURGE_INDEX,
      TRASH_INDEX,
    ];
    const dropped = [IS_READ_CONSTANT_INDEX, DELETED_AT_CONSTANT_INDEX];
    const structureAfter = await structureOf(dataSource, "legacy");
    const afterIndexNames = structureAfter.indexes.map(
      (i: { indexname: string }) => i.indexname,
    );
    expect(afterIndexNames).toEqual(expect.arrayContaining(added));
    for (const removed of dropped) {
      expect(afterIndexNames).not.toContain(removed);
    }
    expect(
      structureAfter.columns.filter(
        (c: { column_name: string }) => c.column_name === "event_id",
      ),
    ).toEqual([
      expect.objectContaining({
        table_name: "notifications",
        character_maximum_length: 128,
        is_nullable: "YES",
        column_default: null,
      }),
    ]);
    expect({
      ...structureAfter,
      columns: structureAfter.columns.filter(
        (c: { column_name: string }) => c.column_name !== "event_id",
      ),
      indexes: structureAfter.indexes.filter(
        (i: { indexname: string }) => !added.includes(i.indexname),
      ),
    }).toEqual({
      ...structureBefore,
      indexes: structureBefore.indexes.filter(
        (i: { indexname: string }) => !dropped.includes(i.indexname),
      ),
    });
    expect(await pendingSchemaChanges(dataSource)).toEqual([]);
    expect(
      await dataSource.query(
        'SELECT "recipient_id", "variables" FROM "legacy"."notifications"',
      ),
    ).toEqual([{ recipient_id: "user-1", variables: { name: "Ada" } }]);
    expect(
      await dataSource.query(
        'SELECT "muted_event_types" FROM "legacy"."user_preferences"',
      ),
    ).toEqual([{ muted_event_types: ["bug"] }]);
    // The template made by hand is kept; the missing ones are added
    expect(
      await dataSource.query(
        `SELECT "title_template" FROM "legacy"."notification_templates" WHERE "key" = 'admin_alert'`,
      ),
    ).toEqual([{ title_template: "Alert: {{title}}" }]);
    expect(
      await dataSource.query(
        'SELECT count(*)::int AS n FROM "legacy"."notification_templates"',
      ),
    ).toEqual([{ n: PLATFORM_TEMPLATES.length }]);
  });

  it("gives a new database the same structure as production", async () => {
    const fresh = await newDatabase("compared_new");
    await (await loadProduction("compared_legacy", productionSchema)).destroy();
    const legacy = await connect("compared_legacy");
    await legacy.runMigrations();

    expect(await structureOf(fresh, "compared_new")).toEqual(
      await structureOf(legacy, "compared_legacy"),
    );
  });

  it("on the schema of production after P1, applies only the later migrations", async () => {
    await (await loadProduction("p1", productionSchemaAfterP1)).destroy();
    const reference = await newDatabase("p1_reference");

    const dataSource = await connect("p1");
    expect((await dataSource.runMigrations()).map((m) => m.name)).toEqual([
      "TrashIndexes1796947200000",
      "DropConstantIndexes1798416000000",
    ]);
    expect(await pendingSchemaChanges(dataSource)).toEqual([]);
    expect(await structureOf(dataSource, "p1")).toEqual(
      await structureOf(reference, "p1_reference"),
    );

    // Replayed, the migrations change nothing and do not fail
    const runner = dataSource.createQueryRunner();
    await new TrashIndexes1796947200000().up(runner);
    await new DropConstantIndexes1798416000000().up(runner);
    await runner.release();
    expect(await structureOf(dataSource, "p1")).toEqual(
      await structureOf(reference, "p1_reference"),
    );
  });

  it("on the 2026-12-13 production schema, drops only the constant indexes and matches a new database", async () => {
    await (await loadProduction("today", productionSchemaToday)).destroy();
    const reference = await newDatabase("today_reference");

    const dataSource = await connect("today");
    expect((await dataSource.runMigrations()).map((m) => m.name)).toEqual([
      "DropConstantIndexes1798416000000",
    ]);
    expect(await pendingSchemaChanges(dataSource)).toEqual([]);
    expect(await structureOf(dataSource, "today")).toEqual(
      await structureOf(reference, "today_reference"),
    );
  });

  it("applies each migration once", async () => {
    await createSchema("rerun");
    const first = await connect("rerun");
    await first.runMigrations();
    await first.destroy();

    const second = await connect("rerun", { migrationsRun: true });

    expect(await second.runMigrations()).toEqual([]);
    expect(
      await second.query(
        `SELECT count(*)::int AS n FROM "rerun"."${NOTIFICATIONS_MIGRATIONS_TABLE}"`,
      ),
    ).toEqual([{ n: NOTIFICATIONS_MIGRATIONS.length }]);
  });

  it("reverts each migration in turn, then refuses to revert the baseline", async () => {
    const dataSource = await newDatabase("reverted");
    const indexes = (name: string) =>
      dataSource.query(
        `SELECT indexname FROM pg_indexes WHERE schemaname = 'reverted' AND indexname = $1`,
        [name],
      );
    const templateCount = async () =>
      (
        await dataSource.query(
          'SELECT count(*)::int AS n FROM "reverted"."notification_templates"',
        )
      )[0].n;
    const eventIdColumns = () =>
      dataSource.query(
        `SELECT column_name FROM information_schema.columns
          WHERE table_schema = 'reverted' AND table_name = 'notifications' AND column_name = 'event_id'`,
      );
    expect(await indexes(INBOX_INDEX)).toHaveLength(1);
    expect(await indexes(EVENT_RECIPIENT_INDEX)).toHaveLength(1);
    expect(await indexes(PURGE_INDEX)).toHaveLength(1);
    expect(await indexes(TRASH_INDEX)).toHaveLength(1);
    expect(await indexes(IS_READ_CONSTANT_INDEX)).toEqual([]);
    expect(await indexes(DELETED_AT_CONSTANT_INDEX)).toEqual([]);

    await dataSource.undoLastMigration();
    expect(await indexes(IS_READ_CONSTANT_INDEX)).toHaveLength(1);
    expect(await indexes(DELETED_AT_CONSTANT_INDEX)).toHaveLength(1);

    await dataSource.undoLastMigration();
    expect(await indexes(PURGE_INDEX)).toEqual([]);
    expect(await indexes(TRASH_INDEX)).toEqual([]);

    // The templates stay: they may have been there before
    await dataSource.undoLastMigration();
    expect(await templateCount()).toBe(PLATFORM_TEMPLATES.length);

    await dataSource.undoLastMigration();
    expect(await indexes(EVENT_RECIPIENT_INDEX)).toEqual([]);
    expect(await eventIdColumns()).toEqual([]);

    await dataSource.undoLastMigration();
    expect(await indexes(INBOX_INDEX)).toEqual([]);

    await expect(dataSource.undoLastMigration()).rejects.toThrow(
      "The baseline migration cannot be reverted.",
    );
    expect(await tablesOf(dataSource, "reverted")).toContain("notifications");
  });

  it("rejects unsafe SQL identifiers in qualifiedName", () => {
    const fakeRunner = (schema: string) =>
      ({ connection: { driver: { schema } } }) as unknown as QueryRunner;

    expect(
      qualifiedName(fakeRunner("variamos_notifications"), "notifications"),
    ).toBe('"variamos_notifications"."notifications"');
    expect(() =>
      qualifiedName(fakeRunner('public"; DROP TABLE x;--'), "notifications"),
    ).toThrow("Invalid SQL schema identifier");
    expect(() =>
      qualifiedName(fakeRunner("public"), 'notifications";--'),
    ).toThrow("Invalid SQL object identifier");
  });

  // EV-142 P1: the tables leave the shared schema by ALTER TABLE ... SET
  // SCHEMA, the migrations table with them. The service, started on the new
  // schema, must find its history there and replay nothing; the way back
  // must do the same.
  describe("tables moved to the schema of the service (EV-142 P1)", () => {
    const TABLES = [
      "notification_templates",
      "notifications",
      "notifications_migrations",
      "user_preferences",
    ];
    // A migration written after the move, which follows DATABASE_SCHEMA
    class LaterMigration1799999999999 implements MigrationInterface {
      async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
          `CREATE TABLE ${qualifiedName(queryRunner, "later_table")} (id int)`,
        );
      }
      async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
          `DROP TABLE ${qualifiedName(queryRunner, "later_table")}`,
        );
      }
    }
    const moveTables = async (from: string, to: string) => {
      const admin = await connect("public", { migrations: [] });
      await admin.query(`CREATE SCHEMA IF NOT EXISTS "${to}"`);
      for (const table of TABLES) {
        await admin.query(
          `ALTER TABLE "${from}"."${table}" SET SCHEMA "${to}"`,
        );
      }
      await admin.destroy();
    };
    const rowsOf = (dataSource: DataSource, schema: string) =>
      Promise.all([
        dataSource.query(
          `SELECT "recipient_id" FROM "${schema}"."notifications"`,
        ),
        dataSource.query(
          `SELECT "user_id" FROM "${schema}"."user_preferences"`,
        ),
        dataSource.query(
          `SELECT count(*)::int AS n FROM "${schema}"."${NOTIFICATIONS_MIGRATIONS_TABLE}"`,
        ),
      ]);

    // The shared schema of before the move: every migration, and one row in
    // each table of the service
    const sharedSchemaWithRows = async (schema: string) => {
      await createSchema(schema);
      const shared = await connect(schema);
      expect(await shared.runMigrations()).toHaveLength(
        NOTIFICATIONS_MIGRATIONS.length,
      );
      await shared.query(
        `INSERT INTO "${schema}"."notifications" ("id", "recipient_id", "template_key")
         VALUES ('5b7f0c3a-1d2e-4f60-8a9b-0c1d2e3f4a5b', 'user-1', 'admin_alert')`,
      );
      await shared.query(
        `INSERT INTO "${schema}"."user_preferences" ("user_id") VALUES ('user-1')`,
      );
      return shared;
    };

    // A later migration applied in the new schema, then reverted: what it
    // applied, and the tables of both schemas while it was there
    const applyAndRevertLater = async (schema: string, former: string) => {
      const later = await connect(schema, {
        migrations: [...NOTIFICATIONS_MIGRATIONS, LaterMigration1799999999999],
      });
      const applied = (await later.runMigrations()).map((m) => m.name);
      const tables = await tablesOf(later, schema);
      const formerTables = await tablesOf(later, former);
      await later.undoLastMigration();
      await later.destroy();
      return { applied, tables, formerTables };
    };

    it("finds its history in the new schema and replays nothing", async () => {
      const shared = await sharedSchemaWithRows("moved_from");
      const before = await rowsOf(shared, "moved_from");
      const structureBefore = await structureOf(shared, "moved_from");
      await shared.destroy();

      await moveTables("moved_from", "moved_to");

      const own = await connect("moved_to");
      expect(await own.runMigrations()).toEqual([]);
      expect(await rowsOf(own, "moved_to")).toEqual(before);
      expect(await structureOf(own, "moved_to")).toEqual(structureBefore);
      expect(await pendingSchemaChanges(own)).toEqual([]);
      expect(await tablesOf(own, "moved_from")).toEqual([]);
      // The sequence of the migrations table followed its column
      expect(
        await own.query("SELECT pg_get_serial_sequence($1, 'id') AS seq", [
          `"moved_to"."${NOTIFICATIONS_MIGRATIONS_TABLE}"`,
        ]),
      ).toEqual([{ seq: `moved_to.${NOTIFICATIONS_MIGRATIONS_TABLE}_id_seq` }]);
      await own.destroy();

      // A later migration lands in the new schema, and is recorded there
      const later = await applyAndRevertLater("moved_to", "moved_from");
      expect(later.applied).toEqual(["LaterMigration1799999999999"]);
      expect(later.tables).toContain("later_table");
      expect(later.formerTables).toEqual([]);
    });

    it("finds it again after the way back, still replaying nothing", async () => {
      await (await sharedSchemaWithRows("back_from")).destroy();
      await moveTables("back_from", "back_to");
      await applyAndRevertLater("back_to", "back_from");

      await moveTables("back_to", "back_from");

      const back = await connect("back_from");
      expect(await back.runMigrations()).toEqual([]);
      expect(await tablesOf(back, "back_from")).toEqual(TABLES);
      expect(await tablesOf(back, "back_to")).toEqual([]);
      const [notifications, preferences, migrations] = await rowsOf(
        back,
        "back_from",
      );
      expect(notifications).toEqual([{ recipient_id: "user-1" }]);
      expect(preferences).toEqual([{ user_id: "user-1" }]);
      expect(migrations).toEqual([{ n: NOTIFICATIONS_MIGRATIONS.length }]);
    });
  });
});
