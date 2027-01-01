import { generateKeyPairSync, hkdfSync } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { HttpStatus } from "@nestjs/common";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { Test, TestingModule } from "@nestjs/testing";
import { CompactSign, SignJWT } from "jose";
import { io, Socket } from "socket.io-client";
import request from "supertest";
import { DataSource } from "typeorm";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { AppModule } from "./../src/app.module.js";
import {
  ACCESS_TOKEN_AUDIENCE,
  ACCESS_TOKEN_ISSUER,
  ACCESS_TOKEN_USE,
  ACCESS_TOKEN_USE_HEADER,
  PUBLIC_KEY_PATH_VARIABLE,
} from "../src/Infrastructure/Auth/AccessTokenVerifier.js";
import { configureApplication } from "../src/Infrastructure/Config/configureApplication.js";
import { NotificationTemplateEntity } from "../src/Infrastructure/Persistence/TypeORM/Entities/NotificationTemplateEntity.js";
import { DbTestHelper, TEST_SCHEMA } from "./db-test-helper.js";
import { CONTAINER_HOOK_TIMEOUT_MS } from "./postgres-image.js";

/** What the gateway sends to a connected user, as far as these tests read it */
type SocketNotification = {
  id: string;
  isRead: boolean;
  templateKey: string;
  variables: Record<string, unknown>;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// Longest wait for a socket event: under the 5 s of a test, so that a missing
// event fails with its name instead of a bare timeout (TST-NOTIF-08)
const SOCKET_WAIT_MS = 3000;

/** The first time `client` emits `event`, or a failure naming it. */
function nextEvent<T>(client: Socket, event: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`no "${event}" within ${SOCKET_WAIT_MS} ms`)),
      SOCKET_WAIT_MS,
    );
    client.once(event, (data: T) => {
      clearTimeout(timer);
      resolve(data);
    });
  });
}

interface PostgresOptions {
  host?: string;
  port?: number;
  username?: string;
  password?: string;
  database?: string;
}

describe("AppModule (e2e)", () => {
  let app: NestExpressApplication;
  let dbHelper: DbTestHelper;
  let dataSource: DataSource;
  const internalToken = "super-secret-internal-token";

  // The session key of the admin; this service gets its public half only
  const sessionKeys = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const keyFolder = mkdtempSync(path.join(tmpdir(), "notifications-e2e-"));
  // Access token as issued by variamos_ms_admin (ADR-0126)
  const userToken = (userId: string, expiresIn: string | number = "15m") =>
    new SignJWT({})
      .setProtectedHeader({
        alg: "RS256",
        typ: "JWT",
        kid: "private-signing-key",
        crit: [ACCESS_TOKEN_USE_HEADER],
        [ACCESS_TOKEN_USE_HEADER]: ACCESS_TOKEN_USE,
      })
      .setSubject(userId)
      .setIssuer(ACCESS_TOKEN_ISSUER)
      .setAudience(ACCESS_TOKEN_AUDIENCE)
      .setIssuedAt()
      .setExpirationTime(expiresIn)
      .sign(sessionKeys.privateKey, {
        crit: { [ACCESS_TOKEN_USE_HEADER]: true },
      });
  const asUser = async (userId: string) => ({
    Authorization: `Bearer ${await userToken(userId)}`,
  });

  beforeAll(async () => {
    dbHelper = new DbTestHelper();
    dataSource = await dbHelper.start();

    // Stubbed for the whole file, and given back after it (TST-NOTIF-11)
    const options = dataSource.options as PostgresOptions;
    vi.stubEnv("DATABASE_HOST", options.host);
    vi.stubEnv("DATABASE_PORT", String(options.port));
    vi.stubEnv("DATABASE_USERNAME", options.username);
    vi.stubEnv("DATABASE_PASSWORD", options.password);
    vi.stubEnv("DATABASE_NAME", options.database);
    // The default of the service, set here so that a local .env does not
    // move the application to another schema than the helper's
    vi.stubEnv("DATABASE_SCHEMA", TEST_SCHEMA);
    vi.stubEnv("NOTIFICATION_INTERNAL_TOKEN", internalToken);
    const publicKeyFile = path.join(keyFolder, "jwtRS256.key.pub");
    writeFileSync(
      publicKeyFile,
      sessionKeys.publicKey.export({ type: "spki", format: "pem" }),
    );
    vi.stubEnv(PUBLIC_KEY_PATH_VARIABLE, publicKeyFile);
  }, 60000);

  beforeEach(async () => {
    await dbHelper.clear();

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    // Built as main.ts builds it: hardening and socket adapter included
    app = moduleFixture.createNestApplication<NestExpressApplication>();
    configureApplication(app);
    await app.init();

    // Create a default template in the database for the tests
    const templateRepo = dataSource.getRepository(NotificationTemplateEntity);
    const template = new NotificationTemplateEntity();
    template.key = "test_template";
    template.titleTemplate = "Hello {{name}}";
    template.bodyTemplate = "You have a new alert.";
    await templateRepo.save(template);
  });

  // Sockets opened by a test, closed after it even when it fails
  const sockets: Socket[] = [];
  const openSocket = (url: string, options: Parameters<typeof io>[1]) => {
    const client = io(url, { ...options, autoConnect: false });
    sockets.push(client);
    return client;
  };

  afterEach(async () => {
    for (const client of sockets.splice(0)) {
      client.close();
    }
    if (app) {
      await app.close();
    }
  });

  afterAll(async () => {
    rmSync(keyFolder, { recursive: true, force: true });
    vi.unstubAllEnvs();
    await dbHelper.stop();
  }, CONTAINER_HOOK_TIMEOUT_MS);

  it("starts with its database reachable", async () => {
    const response = await request(app.getHttpServer())
      .get("/health")
      .expect(HttpStatus.OK);
    expect(response.body).toMatchObject({
      status: "UP",
      serviceName: "variamos_ms_notifications",
      checks: { database: { status: "UP" } },
    });
    expect(response.headers["x-request-id"]).toMatch(UUID);
  });

  describe("X-Request-Id propagation", () => {
    const nginxId = "0f1e2d3c4b5a69788796a5b4c3d2e1f0";
    const uuidId = "550e8400-e29b-41d4-a716-446655440000";

    it.each([
      ["nginx 32-hex", nginxId],
      ["lowercase UUID", uuidId],
    ])(
      "echoes a valid %s X-Request-Id header on /health",
      async (_label, id) => {
        const response = await request(app.getHttpServer())
          .get("/health")
          .set("x-request-id", id)
          .expect(HttpStatus.OK);

        expect(response.headers["x-request-id"]).toBe(id);
      },
    );

    it("replaces a malformed X-Request-Id header with a fresh UUID", async () => {
      const forged = `${nginxId} forged=1`;
      const response = await request(app.getHttpServer())
        .get("/health")
        .set("x-request-id", forged)
        .expect(HttpStatus.OK);

      expect(response.headers["x-request-id"]).toMatch(UUID);
      expect(response.headers["x-request-id"]).not.toBe(forged);
    });

    it("echoes X-Request-Id on authenticated notification routes", async () => {
      const response = await request(app.getHttpServer())
        .get("/notifications")
        .set("x-request-id", nginxId)
        .set(await asUser("user-req-id"))
        .expect(HttpStatus.OK);

      expect(response.headers["x-request-id"]).toBe(nginxId);
    });
  });

  it("answers with the settings of main.ts: security headers, body limit (TST-NOTIF-07)", async () => {
    const response = await request(app.getHttpServer())
      .post("/notifications")
      .set("x-internal-token", internalToken)
      .send({ padding: "x".repeat(150 * 1024) })
      .expect(HttpStatus.PAYLOAD_TOO_LARGE);

    expect(response.headers["x-content-type-options"]).toBe("nosniff");
  });

  describe("HTTP API", () => {
    it("POST /notifications should fail if token is missing or invalid", async () => {
      const response = await request(app.getHttpServer())
        .post("/notifications")
        .send({
          recipients: { userIds: ["user-1"] },
          templateKey: "test_template",
          variables: { name: "Nathan" },
        });
      expect(response.status).toBe(HttpStatus.UNAUTHORIZED);
    });

    it("POST /notifications should validate input using Zod and answer 201 with the count only (NOT-05)", async () => {
      const response = await request(app.getHttpServer())
        .post("/notifications")
        .set("x-internal-token", internalToken)
        .send({
          recipients: { userIds: ["user-1"] },
          templateKey: "test_template",
          variables: { name: "Nathan" },
        })
        .expect(HttpStatus.CREATED);

      expect(response.body).toEqual({ created: 1 });
      expect(
        await dataSource.query(
          `SELECT recipient_id, is_read FROM "${TEST_SCHEMA}".notifications`,
        ),
      ).toEqual([{ recipient_id: "user-1", is_read: false }]);
    });

    it("GET /notifications should retrieve inbox notifications paginated", async () => {
      // First populate one notification
      await request(app.getHttpServer())
        .post("/notifications")
        .set("x-internal-token", internalToken)
        .send({
          recipients: { userIds: ["user-1"] },
          templateKey: "test_template",
          variables: { name: "Nathan" },
        });

      const response = await request(app.getHttpServer())
        .get("/notifications?page=1&limit=5&folder=inbox")
        .set(await asUser("user-1"))
        .expect(HttpStatus.OK);

      expect(response.body).toHaveLength(1);
      expect(response.body[0].templateKey).toBe("test_template");
      // The recipient is the user of the token: not answered
      expect(response.body[0]).not.toHaveProperty("recipientId");
    });

    it("DELETE /notifications/:id should move the notification to trash", async () => {
      // 1. Create a notification, found in the inbox: the send answers
      // only how many it created (NOT-05)
      await request(app.getHttpServer())
        .post("/notifications")
        .set("x-internal-token", internalToken)
        .send({
          recipients: { userIds: ["user-1"] },
          templateKey: "test_template",
          variables: { name: "Nathan" },
        })
        .expect(HttpStatus.CREATED);
      const created = await request(app.getHttpServer())
        .get("/notifications")
        .set(await asUser("user-1"))
        .expect(HttpStatus.OK);
      const notifId = created.body[0].id;

      // 2. Delete it
      await request(app.getHttpServer())
        .delete(`/notifications/${notifId}`)
        .set(await asUser("user-1"))
        .expect(HttpStatus.NO_CONTENT);

      // 3. Verify it is no longer in inbox
      const inboxResponse = await request(app.getHttpServer())
        .get("/notifications?page=1&limit=5&folder=inbox")
        .set(await asUser("user-1"))
        .expect(HttpStatus.OK);
      expect(inboxResponse.body).toHaveLength(0);

      // 4. Verify it is in trash
      const trashResponse = await request(app.getHttpServer())
        .get("/notifications?page=1&limit=5&folder=trash")
        .set(await asUser("user-1"))
        .expect(HttpStatus.OK);
      expect(trashResponse.body).toHaveLength(1);
      expect(trashResponse.body[0].id).toBe(notifId);
    });
  });

  describe("Access control (enforce mode)", () => {
    it("refuses a user route without access token", async () => {
      const response = await request(app.getHttpServer()).get(
        "/notifications?recipientId=user-1",
      );
      expect(response.status).toBe(HttpStatus.UNAUTHORIZED);
    });

    // NOT-01 (ADR-0126, step 4): the former HS256 form, with its key
    // derived from the internal token this service holds, opens nothing
    it("refuses the former HS256 access token, derived from the internal token", async () => {
      const derivedKey = new Uint8Array(
        hkdfSync(
          "sha256",
          internalToken,
          "variamos-notifications",
          "user-access-token:v1",
          32,
        ),
      );
      const forged = await new SignJWT({})
        .setProtectedHeader({ alg: "HS256", typ: "JWT" })
        .setSubject("user-1")
        .setIssuer(ACCESS_TOKEN_ISSUER)
        .setAudience(ACCESS_TOKEN_AUDIENCE)
        .setIssuedAt()
        .setExpirationTime("15m")
        .sign(derivedKey);

      const response = await request(app.getHttpServer())
        .get("/notifications")
        .set("Authorization", `Bearer ${forged}`);
      expect(response.status).toBe(HttpStatus.UNAUTHORIZED);
    });

    it("never lists another user's notifications, whatever recipientId says", async () => {
      await request(app.getHttpServer())
        .post("/notifications")
        .set("x-internal-token", internalToken)
        .send({
          recipients: { userIds: ["user-1"] },
          templateKey: "test_template",
          variables: { name: "Nathan" },
        })
        .expect(HttpStatus.CREATED);

      const response = await request(app.getHttpServer())
        .get("/notifications?recipientId=user-1")
        .set(await asUser("user-2"))
        .expect(HttpStatus.OK);

      expect(response.body).toHaveLength(0);
    });

    it("gives nothing twice when a send is repeated with its key (EV-99, CA-NT-05)", async () => {
      const send = (userIds: string[]) =>
        request(app.getHttpServer())
          .post("/notifications")
          .set("x-internal-token", internalToken)
          .send({
            recipients: { userIds },
            templateKey: "test_template",
            variables: { name: "Nathan" },
            eventId: "announcement-42",
          })
          .expect(HttpStatus.CREATED);

      expect((await send(["user-1"])).body).toEqual({ created: 1 });
      // Repeated after a timeout, with one more recipient: only user-2's
      // notification is created
      expect((await send(["user-1", "user-2"])).body).toEqual({ created: 1 });
      expect(
        await dataSource.query(
          `SELECT recipient_id FROM "${TEST_SCHEMA}".notifications WHERE event_id = 'announcement-42' ORDER BY 1`,
        ),
      ).toEqual([{ recipient_id: "user-1" }, { recipient_id: "user-2" }]);
    });

    it("keeps the health check open", async () => {
      const response = await request(app.getHttpServer()).get("/health");
      expect(response.status).toBe(HttpStatus.OK);
    });

    it("disconnects a socket without access token, even with a userId", async () => {
      await app.listen(0);
      const serverUrl = await app.getUrl();
      const wsClient = openSocket(serverUrl, { query: { userId: "user-1" } });

      const disconnected = nextEvent<string>(wsClient, "disconnect");
      wsClient.connect();

      await expect(disconnected).resolves.toBe("io server disconnect");
    });
  });

  // EV-152 (ADR-0126): the only form of the access token
  describe("Signed access tokens (ADR-0126)", () => {
    const send = (userId: string) =>
      request(app.getHttpServer())
        .post("/notifications")
        .set("x-internal-token", internalToken)
        .send({
          recipients: { userIds: [userId] },
          templateKey: "test_template",
          variables: { name: "Signed" },
        })
        .expect(HttpStatus.CREATED);

    it("reads the inbox of the user of a signed token", async () => {
      await send("user-rs-1");

      const response = await request(app.getHttpServer())
        .get("/notifications")
        .set("Authorization", `Bearer ${await userToken("user-rs-1")}`)
        .expect(HttpStatus.OK);

      expect(response.body).toHaveLength(1);
    });

    it("refuses a session token signed with the same key", async () => {
      await send("user-rs-1");
      const session = await new CompactSign(
        Buffer.from(
          JSON.stringify({
            sub: "user-rs-1",
            roles: ["Administrator"],
            iat: Math.floor(Date.now() / 1000),
            exp: Math.floor(Date.now() / 1000) + 900,
            iss: ACCESS_TOKEN_ISSUER,
            aud: ACCESS_TOKEN_AUDIENCE,
          }),
        ),
      )
        .setProtectedHeader({ alg: "RS256", kid: "private-signing-key" })
        .sign(sessionKeys.privateKey);

      const response = await request(app.getHttpServer())
        .get("/notifications")
        .set("Authorization", `Bearer ${session}`);

      expect(response.status).toBe(HttpStatus.UNAUTHORIZED);
    });

    it("pushes a notification to a socket opened with a signed token", async () => {
      await app.listen(0);
      const client = openSocket(await app.getUrl(), {
        auth: { token: await userToken("user-rs-2") },
      });
      const connected = nextEvent<void>(client, "connect");
      client.connect();
      await connected;
      const received = nextEvent<SocketNotification>(client, "notification");

      await send("user-rs-2");

      expect((await received).variables).toEqual({ name: "Signed" });
    });
  });

  describe("WebSockets", () => {
    // NOT-06: real sockets, over both namespaces, as a browser opens them
    it("refuses the eleventh socket of one account", async () => {
      await app.listen(0);
      const serverUrl = await app.getUrl();
      const token = await userToken("user-ws-cap");
      const socketTo = (namespace: string) =>
        openSocket(`${serverUrl}${namespace}`, {
          auth: { token },
          forceNew: true,
          transports: ["websocket"],
        });
      const connect = async (namespace: string) => {
        const client = socketTo(namespace);
        const connected = nextEvent<void>(client, "connect");
        client.connect();
        await connected;
        return client;
      };

      const open = await Promise.all([
        ...Array.from({ length: 5 }, () => connect("/")),
        ...Array.from({ length: 5 }, () =>
          connect("/variamos_ms_notifications"),
        ),
      ]);
      // A socket connects first, and joins the room of its account only
      // once the server has checked it: a notification to the account
      // reaches all ten when all ten are counted. A fixed wait for a
      // disconnection that does not come failed when the checks took
      // longer than the wait (EV-94)
      const received = open.map((client) =>
        nextEvent<SocketNotification>(client, "notification"),
      );
      await request(app.getHttpServer())
        .post("/notifications")
        .set("x-internal-token", internalToken)
        .send({
          recipients: { userIds: ["user-ws-cap"] },
          templateKey: "test_template",
          variables: { name: "Cap" },
        })
        .expect(HttpStatus.CREATED);
      await Promise.all(received);

      // The eleventh connects, then the server disconnects it after the checks
      const eleventh = socketTo("/");
      const refused = nextEvent<string>(eleventh, "disconnect");
      eleventh.connect();

      await expect(refused).resolves.toBe("io server disconnect");
      expect(open.map((client) => client.connected)).toEqual(
        new Array(10).fill(true),
      );
    });

    it("should dispatch notification to connected WebSocket clients in real-time", async () => {
      // Socket.io needs a listening HTTP server, start NestJS on a random port
      await app.listen(0);
      const serverUrl = await app.getUrl();

      const wsClient = openSocket(serverUrl, {
        auth: { token: await userToken("user-ws-1") },
      });

      const connected = nextEvent<void>(wsClient, "connect");
      wsClient.connect();
      await connected;

      const notificationReceived = nextEvent<SocketNotification>(
        wsClient,
        "notification",
      );

      // Post notification to user-ws-1 via HTTP endpoint
      await request(app.getHttpServer())
        .post("/notifications")
        .set("x-internal-token", internalToken)
        .send({
          recipients: { userIds: ["user-ws-1"] },
          templateKey: "test_template",
          variables: { name: "WS Tester" },
        })
        .expect(HttpStatus.CREATED);

      const receivedPayload = await notificationReceived;
      // A new, unread notification, sent to the room of its recipient
      expect(receivedPayload.id).toMatch(UUID);
      expect(receivedPayload.isRead).toBe(false);
      expect(receivedPayload.templateKey).toBe("test_template");
      expect(receivedPayload.variables).toEqual({ name: "WS Tester" });
      // Neither the recipient nor the actor travels with it
      expect(receivedPayload).not.toHaveProperty("recipientId");
      expect(receivedPayload).not.toHaveProperty("actorId");
    });

    it("should dispatch notification when client connects with /variamos_ms_notifications namespace", async () => {
      await app.listen(0);
      const serverUrl = await app.getUrl();

      const wsClient = openSocket(`${serverUrl}/variamos_ms_notifications`, {
        auth: { token: await userToken("user-ws-2") },
      });

      const connected = nextEvent<void>(wsClient, "connect");
      wsClient.connect();
      await connected;

      const notificationReceived = nextEvent<SocketNotification>(
        wsClient,
        "notification",
      );

      await request(app.getHttpServer())
        .post("/notifications")
        .set("x-internal-token", internalToken)
        .send({
          recipients: { userIds: ["user-ws-2"] },
          templateKey: "test_template",
          variables: { name: "Namespace Tester" },
        })
        .expect(HttpStatus.CREATED);

      const receivedPayload = await notificationReceived;
      // A new, unread notification, sent to the room of its recipient
      expect(receivedPayload.id).toMatch(UUID);
      expect(receivedPayload.isRead).toBe(false);
      expect(receivedPayload.templateKey).toBe("test_template");
      expect(receivedPayload.variables).toEqual({ name: "Namespace Tester" });
      // Neither the recipient nor the actor travels with it
      expect(receivedPayload).not.toHaveProperty("recipientId");
      expect(receivedPayload).not.toHaveProperty("actorId");
    });

    it("closes a socket when its token expires; the client connects again with a new one (ADM-N19)", async () => {
      await app.listen(0);
      const serverUrl = await app.getUrl();
      let tokensGiven = 0;
      const wsClient = openSocket(`${serverUrl}/variamos_ms_notifications`, {
        // As variamos_components: a token asked at each connection
        auth: (callback) => {
          tokensGiven += 1;
          void userToken("user-ws-3", "2s").then((token) =>
            callback({ token }),
          );
        },
      });

      const connected = nextEvent<void>(wsClient, "connect");
      wsClient.connect();
      await connected;
      const firstId = wsClient.id;

      const closed = nextEvent<string>(wsClient, "disconnect");
      await expect(closed).resolves.toBe("transport close");
      await nextEvent<void>(wsClient, "connect");

      expect(tokensGiven).toBe(2);
      expect(wsClient.id).not.toBe(firstId);
      // Back in the room of its user
      const notificationReceived = nextEvent<SocketNotification>(
        wsClient,
        "notification",
      );
      await request(app.getHttpServer())
        .post("/notifications")
        .set("x-internal-token", internalToken)
        .send({
          recipients: { userIds: ["user-ws-3"] },
          templateKey: "test_template",
          variables: { name: "After expiry" },
        })
        .expect(HttpStatus.CREATED);
      expect((await notificationReceived).variables).toEqual({
        name: "After expiry",
      });
    }, 15_000);
  });
});
