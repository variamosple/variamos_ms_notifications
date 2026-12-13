import { DataSource } from "typeorm";
import { PostgresQueryRunner } from "typeorm/driver/postgres/PostgresQueryRunner.js";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { Notification } from "../src/Domain/Entities/Notification.js";
import { NotificationTemplate } from "../src/Domain/Entities/NotificationTemplate.js";
import { UserPreferences } from "../src/Domain/Entities/UserPreferences.js";
import { NotificationEntity } from "../src/Infrastructure/Persistence/TypeORM/Entities/NotificationEntity.js";
import { NotificationTemplateEntity } from "../src/Infrastructure/Persistence/TypeORM/Entities/NotificationTemplateEntity.js";
import { UserPreferencesEntity } from "../src/Infrastructure/Persistence/TypeORM/Entities/UserPreferencesEntity.js";
import { NotificationTemplateTypeORMRepository } from "../src/Infrastructure/Persistence/TypeORM/Repositories/NotificationTemplateTypeORMRepository.js";
import { NotificationTypeORMRepository } from "../src/Infrastructure/Persistence/TypeORM/Repositories/NotificationTypeORMRepository.js";
import { UserPreferencesTypeORMRepository } from "../src/Infrastructure/Persistence/TypeORM/Repositories/UserPreferencesTypeORMRepository.js";
import { DbTestHelper, TEST_SCHEMA } from "./db-test-helper.js";
import { CONTAINER_HOOK_TIMEOUT_MS } from "./postgres-image.js";

describe("Repositories (Integration)", () => {
  let dbHelper: DbTestHelper;
  let dataSource: DataSource;
  let notificationRepo: NotificationTypeORMRepository;
  let templateRepo: NotificationTemplateTypeORMRepository;
  let preferencesRepo: UserPreferencesTypeORMRepository;

  beforeAll(async () => {
    dbHelper = new DbTestHelper();
    dataSource = await dbHelper.start();

    notificationRepo = new NotificationTypeORMRepository(
      dataSource.getRepository(NotificationEntity),
    );
    templateRepo = new NotificationTemplateTypeORMRepository(
      dataSource.getRepository(NotificationTemplateEntity),
    );
    preferencesRepo = new UserPreferencesTypeORMRepository(
      dataSource.getRepository(UserPreferencesEntity),
    );
  }, 60000); // 60s timeout for pulling the postgres docker image and starting it

  beforeEach(async () => {
    await dbHelper.clear();
  });

  afterAll(async () => {
    await dbHelper.stop();
  }, CONTAINER_HOOK_TIMEOUT_MS);

  describe("UserPreferencesRepository", () => {
    it("should save and find user preferences", async () => {
      await preferencesRepo.update("user-1", {
        emailEnabled: true,
        inAppEnabled: false,
        mutedEventTypes: ["event-1"],
      });

      const found = await preferencesRepo.findByUserId("user-1");
      expect(found).toMatchObject({
        userId: "user-1",
        emailEnabled: true,
        inAppEnabled: false,
        mutedEventTypes: ["event-1"],
      });
    });

    it("should return null if user preferences do not exist", async () => {
      const found = await preferencesRepo.findByUserId("non-existent");
      expect(found).toBeNull();
    });

    it("finds the preferences of several users at once, those saved only", async () => {
      await preferencesRepo.update("user-1", { inAppEnabled: false });
      await preferencesRepo.update("user-2", { mutedEventTypes: ["e"] });
      await preferencesRepo.update("user-3", { emailEnabled: true });

      const found = await preferencesRepo.findByUserIds([
        "user-2",
        "user-1",
        "absent",
      ]);

      expect(
        found.map((p) => p.userId).sort((a, b) => a.localeCompare(b)),
      ).toEqual(["user-1", "user-2"]);
      expect(await preferencesRepo.findByUserIds([])).toEqual([]);
    });
  });

  describe("NotificationTemplateRepository", () => {
    it("should save and find template by key", async () => {
      const template = new NotificationTemplate(
        "key-1",
        "Title",
        "Body",
        new Date(),
      );
      await templateRepo.save(template);

      const found = await templateRepo.findByKey("key-1");
      expect(found).toMatchObject({
        key: "key-1",
        titleTemplate: "Title",
        bodyTemplate: "Body",
      });
    });

    it("should return null if template key does not exist", async () => {
      const found = await templateRepo.findByKey("non-existent");
      expect(found).toBeNull();
    });
  });

  describe("NotificationRepository", () => {
    it("saves notifications, and finds one by id", async () => {
      const notif = new Notification({
        id: "42a7b62e-1234-5678-9012-36689f94b8cf",
        recipientId: "user-1",
        actorId: "actor-1",
        templateKey: "key-1",
        variables: { name: "Nathan" },
        metadata: { tags: ["test"] },
        read: false,
        readTime: null,
        createdAt: new Date(),
      });

      await notificationRepo.saveMany([notif]);

      const found = await notificationRepo.findById(
        "42a7b62e-1234-5678-9012-36689f94b8cf",
      );
      expect(found).toMatchObject({
        recipientId: "user-1",
        variables: { name: "Nathan" },
        metadata: { tags: ["test"] },
      });

      const notif2 = new Notification({
        id: "bebfbd90-1234-5678-9012-36689f94b8cf",
        recipientId: "user-1",
        actorId: null,
        templateKey: "key-1",
        variables: {},
        metadata: {},
        read: false,
        readTime: null,
        createdAt: new Date(),
      });

      const saved = await notificationRepo.saveMany([notif2]);
      const found2 = await notificationRepo.findById(
        "bebfbd90-1234-5678-9012-36689f94b8cf",
      );
      expect(found2).toEqual(saved[0]);
    });

    it("saves a batch in one INSERT, all or none (EV-101, OPT-04)", async () => {
      const notifAt = (id: string) =>
        new Notification({
          id,
          recipientId: "user-1",
          actorId: null,
          templateKey: "key-1",
          variables: { n: [1, { a: null }] },
          metadata: {},
          read: false,
          readTime: null,
          createdAt: new Date("2026-10-25T10:00:00Z"),
        });
      const existing = notifAt("11111111-1234-4678-9012-36689f94b8cf");
      await notificationRepo.saveMany([existing]);

      // A batch holding a notification already saved fails as a whole
      await expect(
        notificationRepo.saveMany([
          notifAt("22222222-1234-4678-9012-36689f94b8cf"),
          existing,
        ]),
      ).rejects.toThrow();
      expect(
        await notificationRepo.findById("22222222-1234-4678-9012-36689f94b8cf"),
      ).toBeNull();

      const query = vi.spyOn(PostgresQueryRunner.prototype, "query");
      let queries: string[];
      try {
        await notificationRepo.saveMany(
          Array.from({ length: 50 }, (_, i) =>
            notifAt(`33333333-1234-4678-9012-${String(i).padStart(12, "0")}`),
          ),
        );
        queries = query.mock.calls.map(([sql]) => sql);
      } finally {
        query.mockRestore();
      }
      expect(queries.filter((q) => !/^(START|COMMIT)/.test(q))).toEqual([
        expect.stringMatching(/^INSERT INTO/),
      ]);
      expect(
        (await notificationRepo.findByRecipient("user-1", 1, 100, "inbox"))
          .length,
      ).toBe(51);
    });

    it("saves one notification per send key and recipient, and returns only those saved (EV-99)", async () => {
      const keyed = (id: string, recipientId: string, eventId: string | null) =>
        new Notification({
          id,
          recipientId,
          actorId: null,
          templateKey: "key-1",
          variables: {},
          metadata: {},
          read: false,
          readTime: null,
          createdAt: new Date("2026-11-10T10:00:00Z"),
          trashTime: null,
          eventId,
        });

      const first = await notificationRepo.saveMany([
        keyed("44444444-1234-4678-9012-000000000001", "user-1", "event-1"),
      ]);
      expect(first.map((n) => n.eventId)).toEqual(["event-1"]);

      // Sent again with its key: user-1 is left out, user-2 is saved
      const again = await notificationRepo.saveMany([
        keyed("44444444-1234-4678-9012-000000000002", "user-1", "event-1"),
        keyed("44444444-1234-4678-9012-000000000003", "user-2", "event-1"),
      ]);
      expect(again.map((n) => n.recipientId)).toEqual(["user-2"]);
      expect(
        await notificationRepo.findById("44444444-1234-4678-9012-000000000002"),
      ).toBeNull();

      // Another key, or no key, is saved again for the same recipient
      const others = await notificationRepo.saveMany([
        keyed("44444444-1234-4678-9012-000000000004", "user-1", "event-2"),
        keyed("44444444-1234-4678-9012-000000000005", "user-1", null),
        keyed("44444444-1234-4678-9012-000000000006", "user-1", null),
      ]);
      expect(others).toHaveLength(3);
      expect(
        (
          await notificationRepo.findById(
            "44444444-1234-4678-9012-000000000004",
          )
        )?.eventId,
      ).toBe("event-2");
    });

    it("should support inbox/trash folders and pagination", async () => {
      const notifInbox = new Notification({
        id: "10000000-1234-5678-9012-36689f94b8cf",
        recipientId: "user-1",
        actorId: null,
        templateKey: "key-1",
        variables: {},
        metadata: {},
        read: false,
        readTime: null,
        createdAt: new Date("2026-08-27T10:00:00Z"),
      });

      const notifTrash = new Notification({
        id: "20000000-1234-5678-9012-36689f94b8cf",
        recipientId: "user-1",
        actorId: null,
        templateKey: "key-1",
        variables: {},
        metadata: {},
        read: true,
        readTime: new Date(),
        createdAt: new Date("2026-08-27T11:00:00Z"),
        trashTime: new Date("2026-08-27T12:00:00Z"), // deletedAt
      });

      await notificationRepo.saveMany([notifInbox, notifTrash]);

      // Inbox check (deletedAt is null)
      const inboxList = await notificationRepo.findByRecipient(
        "user-1",
        1,
        10,
        "inbox",
      );
      expect(inboxList).toHaveLength(1);
      expect(inboxList[0]?.id).toBe("10000000-1234-5678-9012-36689f94b8cf");

      // Trash check (deletedAt is not null)
      const trashList = await notificationRepo.findByRecipient(
        "user-1",
        1,
        10,
        "trash",
      );
      expect(trashList).toHaveLength(1);
      expect(trashList[0]?.id).toBe("20000000-1234-5678-9012-36689f94b8cf");
    });

    // EV-156: one query for the badge, the inbox and the trash, that
    // counts the rows of the recipient only
    it("counts the unread, the inbox and the trash of a recipient", async () => {
      const of = (id: string, recipientId: string, read: boolean) =>
        new Notification({
          id,
          recipientId,
          actorId: null,
          templateKey: "key-1",
          variables: {},
          metadata: {},
          read,
          readTime: read ? new Date() : null,
          createdAt: new Date(),
        });
      const trashed = of(
        "c3000000-1234-5678-9012-36689f94b8cf",
        "user-c",
        false,
      );
      trashed.moveToTrash();
      await notificationRepo.saveMany([
        of("c1000000-1234-5678-9012-36689f94b8cf", "user-c", false),
        of("c2000000-1234-5678-9012-36689f94b8cf", "user-c", true),
        trashed,
        of("d1000000-1234-5678-9012-36689f94b8cf", "user-d", false),
      ]);

      expect(await notificationRepo.countAll("user-c")).toEqual({
        unread: 1,
        inbox: 2,
        trash: 1,
      });
      expect(await notificationRepo.countAll("user-none")).toEqual({
        unread: 0,
        inbox: 0,
        trash: 0,
      });
      await expect(notificationRepo.countAll("")).rejects.toThrow(
        "A recipient is required.",
      );
    });

    it("should count unread and mark all as read for a recipient", async () => {
      const notif1 = new Notification({
        id: "30000000-1234-5678-9012-36689f94b8cf",
        recipientId: "user-1",
        actorId: null,
        templateKey: "key-1",
        variables: {},
        metadata: {},
        read: false,
        readTime: null,
        createdAt: new Date(),
      });

      const notif2 = new Notification({
        id: "40000000-1234-5678-9012-36689f94b8cf",
        recipientId: "user-1",
        actorId: null,
        templateKey: "key-1",
        variables: {},
        metadata: {},
        read: false,
        readTime: null,
        createdAt: new Date(),
      });

      await notificationRepo.saveMany([notif1, notif2]);

      const countBefore = await notificationRepo.countUnread("user-1");
      expect(countBefore).toBe(2);

      await notificationRepo.markAllAsRead("user-1");

      const countAfter = await notificationRepo.countUnread("user-1");
      expect(countAfter).toBe(0);
    });

    it("should permanently empty notifications in trash", async () => {
      const notifTrash = new Notification({
        id: "50000000-1234-5678-9012-36689f94b8cf",
        recipientId: "user-1",
        actorId: null,
        templateKey: "key-1",
        variables: {},
        metadata: {},
        read: false,
        readTime: null,
        createdAt: new Date(),
        trashTime: new Date(), // deletedAt
      });

      await notificationRepo.saveMany([notifTrash]);

      const trashBefore = await notificationRepo.findByRecipient(
        "user-1",
        1,
        10,
        "trash",
      );
      expect(trashBefore).toHaveLength(1);

      await notificationRepo.emptyTrash("user-1");

      const trashAfter = await notificationRepo.findByRecipient(
        "user-1",
        1,
        10,
        "trash",
      );
      expect(trashAfter).toHaveLength(0);
    });

    it("purges, for every user, only what was trashed before the date", async () => {
      const at = (id: string, recipientId: string, trashTime: Date | null) =>
        new Notification({
          id,
          recipientId,
          actorId: null,
          templateKey: "key-1",
          variables: {},
          metadata: {},
          read: true,
          readTime: null,
          createdAt: new Date("2026-09-01T10:00:00Z"),
          trashTime,
        });
      await notificationRepo.saveMany([
        at(
          "70000000-0000-4000-8000-000000000001",
          "user-1",
          new Date("2026-10-01T10:00:00Z"),
        ),
        at(
          "70000000-0000-4000-8000-000000000002",
          "user-2",
          new Date("2026-10-02T10:00:00Z"),
        ),
        at(
          "70000000-0000-4000-8000-000000000003",
          "user-1",
          new Date("2026-11-20T10:00:00Z"),
        ),
        at("70000000-0000-4000-8000-000000000004", "user-2", null),
      ]);

      const deleted = await notificationRepo.purgeTrashedBefore(
        new Date("2026-10-24T12:00:00Z"),
      );

      expect(deleted).toBe(2);
      expect(
        await notificationRepo.findById("70000000-0000-4000-8000-000000000001"),
      ).toBeNull();
      expect(
        await notificationRepo.findById("70000000-0000-4000-8000-000000000002"),
      ).toBeNull();
      expect(
        await notificationRepo.findById("70000000-0000-4000-8000-000000000003"),
      ).not.toBeNull();
      expect(
        await notificationRepo.findById("70000000-0000-4000-8000-000000000004"),
      ).not.toBeNull();
    });
  });

  describe("Writes of one notification and of preferences (NOT-07)", () => {
    const ID = "60000000-1234-4678-9012-36689f94b8cf";
    const unread = () =>
      new Notification({
        id: ID,
        recipientId: "user-1",
        actorId: "actor-1",
        templateKey: "key-1",
        variables: { title: "Hello", count: 2 },
        metadata: { tags: ["a"] },
        read: false,
        readTime: null,
        createdAt: new Date("2026-12-01T10:00:00Z"),
        eventId: "event-1",
      });

    beforeEach(async () => {
      await notificationRepo.saveMany([unread()]);
    });

    it("answers the notification as saved, every field read back", async () => {
      const marked = await notificationRepo.markAsRead(ID, "user-1");

      expect(marked).toEqual(await notificationRepo.findById(ID));
      expect(marked).toMatchObject({
        id: ID,
        recipientId: "user-1",
        actorId: "actor-1",
        templateKey: "key-1",
        variables: { title: "Hello", count: 2 },
        metadata: { tags: ["a"] },
        isRead: true,
        createdAt: new Date("2026-12-01T10:00:00Z"),
        deletedAt: null,
        eventId: "event-1",
      });
      expect(marked?.readAt).toBeInstanceOf(Date);
    });

    it("keeps the first date of a notification marked or trashed twice", async () => {
      const read = await notificationRepo.markAsRead(ID, "user-1");
      const trashed = await notificationRepo.moveToTrash(ID, "user-1");
      await new Promise((resolve) => {
        setTimeout(resolve, 20);
      });

      expect((await notificationRepo.markAsRead(ID, "user-1"))?.readAt).toEqual(
        read?.readAt,
      );
      expect(
        (await notificationRepo.moveToTrash(ID, "user-1"))?.deletedAt,
      ).toEqual(trashed?.deletedAt);
    });

    it("restores a notification from the trash", async () => {
      await notificationRepo.moveToTrash(ID, "user-1");

      const restored = await notificationRepo.restore(ID, "user-1");

      expect(restored?.deletedAt).toBeNull();
      expect((await notificationRepo.findById(ID))?.deletedAt).toBeNull();
    });

    it("changes nothing for another recipient, and answers null", async () => {
      expect(await notificationRepo.markAsRead(ID, "user-2")).toBeNull();
      expect(await notificationRepo.moveToTrash(ID, "user-2")).toBeNull();
      await notificationRepo.moveToTrash(ID, "user-1");
      expect(await notificationRepo.restore(ID, "user-2")).toBeNull();

      const row = await notificationRepo.findById(ID);
      expect(row?.isRead).toBe(false);
      expect(row?.deletedAt).toBeInstanceOf(Date);
    });

    it("keeps a notification in the trash when it is marked as read after", async () => {
      await notificationRepo.moveToTrash(ID, "user-1");
      await notificationRepo.markAsRead(ID, "user-1");

      const row = await notificationRepo.findById(ID);
      expect(row?.deletedAt).toBeInstanceOf(Date);
      expect(row?.isRead).toBe(true);
    });

    it("keeps both changes when a mark and a move to the trash run at once", async () => {
      for (let round = 0; round < 10; round += 1) {
        await notificationRepo.restore(ID, "user-1");
        await dataSource.query(
          `UPDATE "${TEST_SCHEMA}".notifications SET is_read = false, read_at = NULL`,
        );

        await Promise.all([
          notificationRepo.markAsRead(ID, "user-1"),
          notificationRepo.moveToTrash(ID, "user-1"),
        ]);

        const row = await notificationRepo.findById(ID);
        expect(row?.isRead).toBe(true);
        expect(row?.deletedAt).toBeInstanceOf(Date);
      }
    });

    it("does not write again a notification deleted in the meantime", async () => {
      await notificationRepo.moveToTrash(ID, "user-1");
      await notificationRepo.emptyTrash("user-1");

      expect(await notificationRepo.markAsRead(ID, "user-1")).toBeNull();
      expect(await notificationRepo.restore(ID, "user-1")).toBeNull();
      expect(await notificationRepo.moveToTrash(ID, "user-1")).toBeNull();
      expect(await notificationRepo.findById(ID)).toBeNull();
    });

    it("creates the preferences at the first change, defaults for the rest", async () => {
      const saved = await preferencesRepo.update("user-1", {
        emailEnabled: false,
      });

      expect(saved).toEqual(new UserPreferences("user-1", false, true, []));
      expect(await preferencesRepo.findByUserId("user-1")).toEqual(saved);
    });

    it("keeps two first changes sent at once, without a key conflict", async () => {
      await Promise.all([
        preferencesRepo.update("user-1", { emailEnabled: false }),
        preferencesRepo.update("user-1", { mutedEventTypes: ["bug"] }),
      ]);

      expect(await preferencesRepo.findByUserId("user-1")).toEqual(
        new UserPreferences("user-1", false, true, ["bug"]),
      );
    });

    it("writes only the fields given, the others keep their value", async () => {
      await preferencesRepo.update("user-1", {
        emailEnabled: false,
        inAppEnabled: false,
        mutedEventTypes: ["bug"],
      });

      await Promise.all([
        preferencesRepo.update("user-1", { emailEnabled: true }),
        preferencesRepo.update("user-1", { mutedEventTypes: [] }),
      ]);

      expect(await preferencesRepo.findByUserId("user-1")).toEqual(
        new UserPreferences("user-1", true, false, []),
      );
    });

    it("writes nothing without any field", async () => {
      expect(await preferencesRepo.update("user-1", {})).toEqual(
        UserPreferences.defaultsFor("user-1"),
      );
      expect(await preferencesRepo.findByUserId("user-1")).toBeNull();
    });
  });

  describe("NotificationRepository scope (CA-NT-01)", () => {
    const unread = (id: string, recipientId: string) =>
      new Notification({
        id,
        recipientId,
        actorId: null,
        templateKey: "key-1",
        variables: {},
        metadata: {},
        read: false,
        readTime: null,
        createdAt: new Date(),
      });

    beforeEach(async () => {
      await notificationRepo.saveMany([
        unread("a1000000-1234-5678-9012-36689f94b8cf", "user-a"),
        unread("b1000000-1234-5678-9012-36689f94b8cf", "user-b"),
      ]);
    });

    it("marks only the given recipient's notifications as read", async () => {
      await notificationRepo.markAllAsRead("user-a");

      expect(await notificationRepo.countUnread("user-a")).toBe(0);
      expect(await notificationRepo.countUnread("user-b")).toBe(1);
    });

    it.each(["", undefined])(
      "refuses to mark all as read without recipient (%j) and touches no row",
      async (recipientId) => {
        await expect(
          notificationRepo.markAllAsRead(recipientId as unknown as string),
        ).rejects.toThrow("A recipient is required.");

        expect(await notificationRepo.countUnread("user-a")).toBe(1);
        expect(await notificationRepo.countUnread("user-b")).toBe(1);
      },
    );

    it("refuses to list or empty the trash without recipient", async () => {
      await expect(
        notificationRepo.findByRecipient("", 1, 10, "inbox"),
      ).rejects.toThrow("A recipient is required.");
      await expect(notificationRepo.emptyTrash("")).rejects.toThrow(
        "A recipient is required.",
      );
    });
  });

  describe("NotificationRepository pagination (TST-NOTIF-13)", () => {
    it("pages 25 notifications by 10, newest first", async () => {
      const base = new Date("2026-10-01T00:00:00Z").getTime();
      await notificationRepo.saveMany(
        Array.from(
          { length: 25 },
          (_, i) =>
            new Notification({
              id: `${String(i).padStart(8, "0")}-1234-4678-9012-36689f94b8cf`,
              recipientId: "user-p",
              actorId: null,
              templateKey: "key-1",
              variables: {},
              metadata: {},
              read: false,
              readTime: null,
              createdAt: new Date(base + i * 60_000),
            }),
        ),
      );

      const pages = await Promise.all(
        [1, 2, 3].map((page) =>
          notificationRepo.findByRecipient("user-p", page, 10, "inbox"),
        ),
      );

      expect(pages.map((p) => p.length)).toEqual([10, 10, 5]);
      const times = pages.flat().map((n) => n.createdAt.getTime());
      expect(times).toEqual([...times].sort((a, b) => b - a));
      expect(new Set(pages.flat().map((n) => n.id)).size).toBe(25);
    });

    // Rows of the same instant: the id breaks the tie, so each one appears
    // on one page only, always the same (NOT-14)
    it.each([
      ["inbox", null],
      ["trash", new Date("2026-10-02T00:00:00Z")],
    ] as const)(
      "pages the %s by id when the rows have the same time",
      async (folder, trashTime) => {
        const createdAt = new Date("2026-10-01T00:00:00Z");
        const ids = Array.from(
          { length: 25 },
          (_, i) => `${String(i).padStart(8, "0")}-1234-4678-9012-36689f94b8cf`,
        );
        // Saved out of order: without the tie-break, the rows would come
        // back in the order PostgreSQL holds them
        const saved = ids.map((_, i) => ids[(i * 7) % ids.length] as string);
        await notificationRepo.saveMany(
          saved.map(
            (id) =>
              new Notification({
                id,
                recipientId: "user-t",
                actorId: null,
                templateKey: "key-1",
                variables: {},
                metadata: {},
                read: false,
                readTime: null,
                createdAt,
                trashTime,
              }),
          ),
        );

        const read = () =>
          Promise.all(
            [1, 2, 3].map((page) =>
              notificationRepo.findByRecipient("user-t", page, 10, folder),
            ),
          );
        const pages = await read();

        expect(pages.flat().map((n) => n.id)).toEqual([...ids].reverse());
        expect(await read()).toEqual(pages);
      },
    );
  });

  // The purge and the trash read trashed rows only: each has its index
  // (NOT-20). Sequential scans are turned off so that the plan shows which
  // index can serve the query, whatever the size of the test table.
  describe("Indexes of the trash (NOT-20)", () => {
    const planOf = async (sql: string, parameters: unknown[]) => {
      const runner = dataSource.createQueryRunner();
      try {
        await runner.startTransaction();
        await runner.query("SET LOCAL enable_seqscan = off");
        const rows: { "QUERY PLAN": string }[] = await runner.query(
          `EXPLAIN ${sql}`,
          parameters,
        );
        return rows.map((row) => row["QUERY PLAN"]).join("\n");
      } finally {
        await runner.rollbackTransaction();
        await runner.release();
      }
    };

    // As in production: most rows in the inbox, a few in the trash, and
    // only the oldest of those past the purge date
    beforeEach(async () => {
      const trashTime = (i: number) => {
        if (i % 20 !== 0) return null;
        return i % 200 === 0
          ? new Date("2026-09-05T00:00:00Z")
          : new Date("2026-10-30T00:00:00Z");
      };
      await notificationRepo.saveMany(
        Array.from(
          { length: 2000 },
          (_, i) =>
            new Notification({
              id: `${String(i).padStart(8, "0")}-1234-4678-9012-36689f94b8cf`,
              recipientId: `user-${Math.floor(i / 400).toString()}`,
              actorId: null,
              templateKey: "key-1",
              variables: {},
              metadata: {},
              read: false,
              readTime: null,
              createdAt: new Date(Date.UTC(2026, 8, 1, 0, i)),
              trashTime: trashTime(i),
            }),
        ),
      );
      await dataSource.query(`ANALYZE "${TEST_SCHEMA}"."notifications"`);
    });

    it("purges through the index of the trashed rows", async () => {
      expect(
        await planOf(
          `DELETE FROM "${TEST_SCHEMA}"."notifications" WHERE "deleted_at" < $1`,
          [new Date("2026-10-24T00:00:00Z")],
        ),
      ).toContain("idx_notifications_purge");
    });

    it("reads a trash through its own index", async () => {
      expect(
        await planOf(
          `SELECT * FROM "${TEST_SCHEMA}"."notifications"
            WHERE "recipient_id" = $1 AND "deleted_at" IS NOT NULL
            ORDER BY "created_at" DESC, "id" DESC LIMIT 10`,
          ["user-0"],
        ),
      ).toContain("idx_notifications_trash");
    });
  });
});
