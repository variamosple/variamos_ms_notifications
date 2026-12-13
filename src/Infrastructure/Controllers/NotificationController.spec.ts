import { HttpStatus, type INestApplication, Logger } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { Test } from "@nestjs/testing";
import request from "supertest";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { Notification } from "../../Domain/Entities/Notification.js";
import { UserPreferences } from "../../Domain/Entities/UserPreferences.js";
import { TemplateNotConfiguredError } from "../../Domain/Errors/NotificationErrors.js";
import { DeleteNotificationUseCase } from "../../UseCases/DeleteNotificationUseCase.js";
import { EmptyTrashUseCase } from "../../UseCases/EmptyTrashUseCase.js";
import { GetInboxUseCase } from "../../UseCases/GetInboxUseCase.js";
import { GetNotificationCountsUseCase } from "../../UseCases/GetNotificationCountsUseCase.js";
import { ManagePreferencesUseCase } from "../../UseCases/ManagePreferencesUseCase.js";
import { MarkAllAsReadUseCase } from "../../UseCases/MarkAllAsReadUseCase.js";
import { MarkAsReadUseCase } from "../../UseCases/MarkAsReadUseCase.js";
import { RestoreNotificationUseCase } from "../../UseCases/RestoreNotificationUseCase.js";
import { SendNotificationUseCase } from "../../UseCases/SendNotificationUseCase.js";
import { AccessTokenVerifier } from "../Auth/AccessTokenVerifier.js";
import { UserAccessGuard } from "../Auth/UserAccessGuard.js";
import { NOTIFICATION_CONTROLLERS } from "./notificationControllers.js";

/**
 * The HTTP contract of every route (EV-110 lot 1, EV-68). The user routes
 * go through `asUser`, with the access token of user-1: the recipient is
 * that user, and the old `recipientId` parameter that some calls still send
 * is ignored, not refused (TRV-66).
 */
const INTERNAL_TOKEN = "test-internal-token";
const N1 = "11111111-1111-4111-8111-111111111111";
const CREATED = new Date("2026-10-29T10:00:00.000Z");
const READ = new Date("2026-10-29T11:00:00.000Z");
const readNotification = () =>
  new Notification({
    id: N1,
    recipientId: "user-1",
    actorId: "admin-1",
    templateKey: "welcome",
    variables: { name: "Ana" },
    metadata: { link: "/bugs" },
    read: true,
    readTime: READ,
    createdAt: CREATED,
  });
// Every field a client receives, in JSON: neither the actor (NOT-09) nor
// the recipient, always the user of the token
const READ_NOTIFICATION_BODY = {
  id: N1,
  templateKey: "welcome",
  variables: { name: "Ana" },
  metadata: { link: "/bugs" },
  isRead: true,
  readAt: READ.toISOString(),
  createdAt: CREATED.toISOString(),
  deletedAt: null,
};

const useCases = {
  send: { execute: vi.fn() },
  inbox: { execute: vi.fn() },
  counts: { execute: vi.fn() },
  markAsRead: { execute: vi.fn() },
  markAllAsRead: { execute: vi.fn() },
  emptyTrash: { execute: vi.fn() },
  delete: { execute: vi.fn() },
  restore: { execute: vi.fn() },
  preferences: { get: vi.fn(), update: vi.fn() },
};

describe("NotificationController HTTP contract", () => {
  let app: INestApplication;

  const http = () => request(app.getHttpServer());
  const asUser = (pending: request.Test) =>
    pending.set("Authorization", "Bearer token-of-user-1");

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: NOTIFICATION_CONTROLLERS,
      providers: [
        { provide: SendNotificationUseCase, useValue: useCases.send },
        { provide: GetInboxUseCase, useValue: useCases.inbox },
        { provide: GetNotificationCountsUseCase, useValue: useCases.counts },
        { provide: MarkAsReadUseCase, useValue: useCases.markAsRead },
        { provide: MarkAllAsReadUseCase, useValue: useCases.markAllAsRead },
        { provide: EmptyTrashUseCase, useValue: useCases.emptyTrash },
        { provide: DeleteNotificationUseCase, useValue: useCases.delete },
        { provide: RestoreNotificationUseCase, useValue: useCases.restore },
        { provide: ManagePreferencesUseCase, useValue: useCases.preferences },
        {
          provide: AccessTokenVerifier,
          useValue: {
            verify: async (token: string | null) =>
              token === "token-of-user-1" ? { userId: "user-1" } : null,
          },
        },
        { provide: APP_GUARD, useClass: UserAccessGuard },
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("NOTIFICATION_INTERNAL_TOKEN", INTERNAL_TOKEN);
  });

  afterAll(async () => {
    await app.close();
  });

  describe("POST /notifications (internal)", () => {
    const body = {
      recipients: { userIds: ["user-1"] },
      templateKey: "welcome",
      variables: { name: "Ana" },
    };

    it("refuses a call without the internal token", async () => {
      await http()
        .post("/notifications")
        .send(body)
        .expect(HttpStatus.UNAUTHORIZED);
      expect(useCases.send.execute).not.toHaveBeenCalled();
    });

    it("refuses a call with a wrong internal token", async () => {
      await http()
        .post("/notifications")
        .set("x-internal-token", "wrong")
        .send(body)
        .expect(HttpStatus.UNAUTHORIZED);
      expect(useCases.send.execute).not.toHaveBeenCalled();
    });

    it("sends a valid notification with defaults filled in, and answers only the count", async () => {
      useCases.send.execute.mockResolvedValue([readNotification()]);

      const response = await http()
        .post("/notifications")
        .set("x-internal-token", INTERNAL_TOKEN)
        .send(body)
        .expect(HttpStatus.CREATED);

      expect(response.body).toEqual({ created: 1 });
      expect(useCases.send.execute).toHaveBeenCalledWith({
        recipients: { userIds: ["user-1"] },
        templateKey: "welcome",
        variables: { name: "Ana" },
        metadata: {},
        actorId: undefined,
        mandatory: false,
      });
    });

    it("answers 500 with TEMPLATE_NOT_CONFIGURED for an unknown template", async () => {
      const error = vi
        .spyOn(Logger.prototype, "error")
        .mockImplementation(() => {});
      useCases.send.execute.mockRejectedValue(
        new TemplateNotConfiguredError("welcome"),
      );

      const response = await http()
        .post("/notifications")
        .set("x-internal-token", INTERNAL_TOKEN)
        .send(body)
        .expect(HttpStatus.INTERNAL_SERVER_ERROR);

      expect(response.body).toEqual({
        statusCode: 500,
        error: "Internal Server Error",
        errorCode: "TEMPLATE_NOT_CONFIGURED",
        message: "The notification template is not configured.",
      });
      expect(error).toHaveBeenCalledWith(expect.stringContaining("welcome"));
      error.mockRestore();
    });

    it("answers 400 with the path and message of each issue only", async () => {
      const response = await http()
        .post("/notifications")
        .set("x-internal-token", INTERNAL_TOKEN)
        .send({ ...body, templateKey: "" })
        .expect(HttpStatus.BAD_REQUEST);

      expect(response.body.message).toBe("Validation failed");
      expect(response.body.errors.length).toBeGreaterThan(0);
      for (const issue of response.body.errors) {
        expect(Object.keys(issue).sort((a, b) => a.localeCompare(b))).toEqual([
          "message",
          "path",
        ]);
      }
    });

    it.each([
      ["no recipient", { ...body, recipients: {} }],
      [
        "empty recipient lists",
        { ...body, recipients: { userIds: [], roles: [] } },
      ],
      ["an empty template key", { ...body, templateKey: "" }],
      ["a too long template key", { ...body, templateKey: "k".repeat(101) }],
      ["an empty user id", { ...body, recipients: { userIds: [""] } }],
      [
        "variables nested too deeply",
        { ...body, variables: { a: { b: { c: { d: { e: { f: 1 } } } } } } },
      ],
      [
        "a too long variable",
        { ...body, variables: { text: "x".repeat(10_001) } },
      ],
      [
        "too many metadata keys",
        {
          ...body,
          metadata: Object.fromEntries(
            Array.from({ length: 51 }, (_, i) => [`k${i}`, i]),
          ),
        },
      ],
      [
        "role recipients",
        { ...body, recipients: { roles: ["administrator"] } },
      ],
      [
        "role recipients next to user ids",
        {
          ...body,
          recipients: { userIds: ["user-1"], roles: ["administrator"] },
        },
      ],
      ["variables that are not an object", { ...body, variables: "Ana" }],
    ])("answers 400 for %s", async (_label, invalid) => {
      await http()
        .post("/notifications")
        .set("x-internal-token", INTERNAL_TOKEN)
        .send(invalid)
        .expect(HttpStatus.BAD_REQUEST);
      expect(useCases.send.execute).not.toHaveBeenCalled();
    });
  });

  describe("GET /notifications", () => {
    it("passes the recipient, page, limit and folder to the use case", async () => {
      useCases.inbox.execute.mockResolvedValue([readNotification()]);

      const response = await asUser(
        http().get(
          "/notifications?recipientId=user-1&page=2&limit=5&folder=trash",
        ),
      ).expect(HttpStatus.OK);

      expect(response.body).toEqual([READ_NOTIFICATION_BODY]);
      expect(useCases.inbox.execute).toHaveBeenCalledWith({
        recipientId: "user-1",
        page: 2,
        limit: 5,
        folder: "trash",
      });
    });

    // NOT-09: the account of the administrator who sent it, kept in the
    // database, left out of the answer as of the realtime message
    it("does not answer the actor of a notification", async () => {
      useCases.inbox.execute.mockResolvedValue([readNotification()]);

      const response = await asUser(http().get("/notifications")).expect(
        HttpStatus.OK,
      );

      expect(response.body).toHaveLength(1);
      expect(response.body[0]).not.toHaveProperty("actorId");
      expect(JSON.stringify(response.body)).not.toContain("admin-1");
    });

    // The recipient is always the user of the token: no client reads it
    it("does not answer the recipient of a notification", async () => {
      useCases.inbox.execute.mockResolvedValue([readNotification()]);
      useCases.markAsRead.execute.mockResolvedValue(readNotification());
      useCases.restore.execute.mockResolvedValue(readNotification());

      const answers = [
        await asUser(http().get("/notifications")).expect(HttpStatus.OK),
        await asUser(http().patch(`/notifications/${N1}/read`)).expect(
          HttpStatus.OK,
        ),
        await asUser(http().patch(`/notifications/${N1}/restore`)).expect(
          HttpStatus.OK,
        ),
      ];

      for (const answer of answers) {
        expect(JSON.stringify(answer.body)).not.toContain("recipientId");
        expect(JSON.stringify(answer.body)).not.toContain("user-1");
      }
    });

    it("uses page 1, limit 10 and the inbox by default", async () => {
      useCases.inbox.execute.mockResolvedValue([]);

      await asUser(http().get("/notifications?recipientId=user-1")).expect(
        HttpStatus.OK,
      );

      expect(useCases.inbox.execute).toHaveBeenCalledWith({
        recipientId: "user-1",
        page: 1,
        limit: 10,
        folder: "inbox",
      });
    });

    it.each([
      ["a non-numeric page", "page=abc"],
      ["a negative page", "page=-1"],
      ["a limit above 100", "limit=1000000"],
      ["a zero limit", "limit=0"],
      ["an unknown folder", "folder=foo"],
    ])("answers 400 for %s", async (_label, params) => {
      await asUser(
        http().get(`/notifications?recipientId=user-1&${params}`),
      ).expect(HttpStatus.BAD_REQUEST);

      expect(useCases.inbox.execute).not.toHaveBeenCalled();
    });

    it("accepts the largest page size", async () => {
      useCases.inbox.execute.mockResolvedValue([]);

      await asUser(
        http().get("/notifications?recipientId=user-1&limit=100"),
      ).expect(HttpStatus.OK);

      expect(useCases.inbox.execute).toHaveBeenCalledWith(
        expect.objectContaining({ limit: 100 }),
      );
    });
  });

  describe("PATCH /notifications/:id/read", () => {
    it("marks the notification as read and returns the use case result", async () => {
      useCases.markAsRead.execute.mockResolvedValue(readNotification());

      const response = await asUser(
        http().patch(`/notifications/${N1}/read`),
      ).expect(HttpStatus.OK);

      expect(response.body).toEqual(READ_NOTIFICATION_BODY);
      expect(useCases.markAsRead.execute).toHaveBeenCalledWith(N1, {
        userId: "user-1",
      });
    });
  });

  describe("GET /notifications/counts", () => {
    it("answers the counts of the token user, whatever recipientId says", async () => {
      useCases.counts.execute.mockResolvedValue({
        unread: 25,
        inbox: 35,
        trash: 4,
      });

      const response = await asUser(
        http().get("/notifications/counts?recipientId=user-2"),
      ).expect(HttpStatus.OK);

      expect(response.body).toEqual({ unread: 25, inbox: 35, trash: 4 });
      expect(useCases.counts.execute).toHaveBeenCalledWith("user-1");
    });

    it("refuses a request without token", async () => {
      await http().get("/notifications/counts").expect(HttpStatus.UNAUTHORIZED);
      expect(useCases.counts.execute).not.toHaveBeenCalled();
    });
  });

  describe("PATCH /notifications/read-all", () => {
    it("answers 204 and marks the recipient's notifications as read", async () => {
      await asUser(
        http().patch("/notifications/read-all?recipientId=user-1"),
      ).expect(HttpStatus.NO_CONTENT);

      expect(useCases.markAllAsRead.execute).toHaveBeenCalledWith("user-1");
      expect(useCases.markAsRead.execute).not.toHaveBeenCalled();
    });
  });

  describe("DELETE /notifications/trash", () => {
    it("answers 204 and empties the recipient's trash, not a notification named trash", async () => {
      await asUser(
        http().delete("/notifications/trash?recipientId=user-1"),
      ).expect(HttpStatus.NO_CONTENT);

      expect(useCases.emptyTrash.execute).toHaveBeenCalledWith("user-1");
      expect(useCases.delete.execute).not.toHaveBeenCalled();
    });
  });

  describe("notification id", () => {
    it.each(["PATCH", "DELETE"])(
      "%s answers 400 for an id that is not a UUID",
      async (method) => {
        const pending =
          method === "PATCH"
            ? http().patch("/notifications/not-a-uuid/read")
            : http().delete("/notifications/not-a-uuid");

        await asUser(pending).expect(HttpStatus.BAD_REQUEST);
        expect(useCases.markAsRead.execute).not.toHaveBeenCalled();
        expect(useCases.delete.execute).not.toHaveBeenCalled();
      },
    );
  });

  describe("DELETE /notifications/:id", () => {
    it("answers 204 and deletes the notification", async () => {
      await asUser(http().delete(`/notifications/${N1}`)).expect(
        HttpStatus.NO_CONTENT,
      );

      expect(useCases.delete.execute).toHaveBeenCalledWith(N1, {
        userId: "user-1",
      });
    });
  });

  describe("PATCH /notifications/:id/restore", () => {
    it("answers the notification taken out of the trash", async () => {
      useCases.restore.execute.mockResolvedValue(readNotification());

      const response = await asUser(
        http().patch(`/notifications/${N1}/restore`),
      ).expect(HttpStatus.OK);

      expect(useCases.restore.execute).toHaveBeenCalledWith(N1, {
        userId: "user-1",
      });
      expect(response.body).toEqual(READ_NOTIFICATION_BODY);
    });

    it("answers 400 for an id that is not a UUID", async () => {
      await asUser(http().patch("/notifications/not-a-uuid/restore")).expect(
        HttpStatus.BAD_REQUEST,
      );

      expect(useCases.restore.execute).not.toHaveBeenCalled();
    });
  });

  describe("/notifications/preferences", () => {
    it("GET returns the recipient's preferences", async () => {
      useCases.preferences.get.mockResolvedValue(
        new UserPreferences("user-1", false, true, ["bug"]),
      );

      const response = await asUser(
        http().get("/notifications/preferences?recipientId=user-1"),
      ).expect(HttpStatus.OK);

      expect(response.body).toEqual({
        userId: "user-1",
        emailEnabled: false,
        inAppEnabled: true,
        mutedEventTypes: ["bug"],
      });
      expect(useCases.preferences.get).toHaveBeenCalledWith("user-1");
    });

    it("PATCH updates the preferences", async () => {
      useCases.preferences.update.mockResolvedValue(
        UserPreferences.defaultsFor("user-1"),
      );

      await asUser(
        http()
          .patch("/notifications/preferences?recipientId=user-1")
          .send({ emailEnabled: false, mutedEventTypes: ["bug"] }),
      ).expect(HttpStatus.OK);

      expect(useCases.preferences.update).toHaveBeenCalledWith("user-1", {
        emailEnabled: false,
        mutedEventTypes: ["bug"],
      });
    });

    it.each([
      ["an unknown field", { emailEnabled: true, admin: true }],
      ["a wrong type", { emailEnabled: "yes" }],
    ])("PATCH answers 400 for %s", async (_label, invalid) => {
      await asUser(
        http()
          .patch("/notifications/preferences?recipientId=user-1")
          .send(invalid),
      ).expect(HttpStatus.BAD_REQUEST);

      expect(useCases.preferences.update).not.toHaveBeenCalled();
    });
  });
});
