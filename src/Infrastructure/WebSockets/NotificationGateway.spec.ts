import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Logger } from "@nestjs/common";
import { GATEWAY_OPTIONS } from "@nestjs/websockets/constants.js";
import type { Server, Socket } from "socket.io";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Notification } from "../../Domain/Entities/Notification.js";
import type { AccessTokenVerifier } from "../Auth/AccessTokenVerifier.js";
import { getRequestId, isValidRequestId } from "../Logging/requestContext.js";
import {
  NotificationGateway,
  RootNotificationGateway,
  SOCKET_MAX_MESSAGE_BYTES,
} from "./NotificationGateway.js";
import { SOCKET_LIMITS, SocketQuota } from "./SocketQuota.js";

/**
 * How both gateways accept connections and route events (EV-110, EV-68):
 * a client joins the room of its access token's user, never a userId it
 * gives (TRV-66). The sockets and servers are fakes: no network is used.
 */
type FakeSocket = Socket & {
  join: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
  conn: { close: ReturnType<typeof vi.fn> };
};

let socketCount = 0;

const fakeSocket = (
  handshake: {
    auth?: Record<string, unknown>;
    query?: Record<string, unknown>;
    address?: string;
    headers?: Record<string, string>;
  },
  id = "socket-1",
): FakeSocket => {
  socketCount += 1;
  const socket = {
    id,
    disconnected: false,
    handshake: {
      auth: {},
      query: {},
      address: "203.0.113.10",
      headers: {},
      ...handshake,
    },
    join: vi.fn(),
    disconnect: vi.fn(() => {
      socket.disconnected = true;
    }),
    conn: { close: vi.fn() },
  };
  return socket as unknown as FakeSocket;
};

/** A socket with its own id, as socket.io gives each one. */
const nextSocket = (
  handshake: Parameters<typeof fakeSocket>[0] = {
    auth: { token: "valid-token" },
  },
) => fakeSocket(handshake, `socket-${(socketCount + 1).toString()}`);

const fakeServer = () => {
  const emit = vi.fn();
  const to = vi.fn().mockReturnValue({ emit });
  return { server: { to } as unknown as Server, to, emit };
};

// When "valid-token" expires: far enough for the tests that do not wait
let tokenExpiresAt = new Date(Date.now() + 15 * 60 * 1000);

// Verifier that knows one token: "valid-token" for "user-from-token"
const verifier = {
  verifyAccess: vi.fn(async (token: string | null | undefined) =>
    token === "valid-token"
      ? { userId: "user-from-token", expiresAt: tokenExpiresAt }
      : null,
  ),
} as unknown as AccessTokenVerifier;

const rootGateway = (quota = new SocketQuota()) =>
  new RootNotificationGateway(verifier, quota);
const namespaceGateway = (quota = new SocketQuota()) =>
  new NotificationGateway(rootGateway(quota), verifier, quota);

const setServer = (gateway: object, server: Server) => {
  (gateway as { server: Server }).server = server;
};

const notification = () =>
  new Notification({
    id: "n-1",
    recipientId: "user-1",
    actorId: "actor-1",
    templateKey: "welcome",
    variables: { name: "Ana" },
    metadata: { source: "admin" },
    read: false,
    readTime: null,
    createdAt: new Date("2026-10-16T10:00:00Z"),
  });

describe.each([
  ["RootNotificationGateway", rootGateway],
  ["NotificationGateway", namespaceGateway],
])("%s connections", (_name, createGateway) => {
  beforeEach(() => {
    vi.spyOn(Logger.prototype, "log").mockImplementation(() => {});
    vi.spyOn(Logger.prototype, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("disconnects a client without a token", async () => {
    const client = fakeSocket({});

    await createGateway().handleConnection(client);

    expect(client.disconnect).toHaveBeenCalledWith(true);
    expect(client.join).not.toHaveBeenCalled();
  });

  it.each([
    ["the handshake auth", { auth: { userId: "user-1" } }],
    ["the query", { query: { userId: "user-1" } }],
    ["the query, as a list", { query: { userId: ["user-1", "user-2"] } }],
  ])(
    "disconnects a client that only gives a userId in %s",
    async (_where, handshake) => {
      const client = fakeSocket(handshake);

      await createGateway().handleConnection(client);

      expect(client.disconnect).toHaveBeenCalledWith(true);
      expect(client.join).not.toHaveBeenCalled();
    },
  );

  it("disconnects a client with a forged token, even with a userId", async () => {
    const client = fakeSocket({
      auth: { token: "forged-token", userId: "user-1" },
    });

    await createGateway().handleConnection(client);

    expect(client.disconnect).toHaveBeenCalledWith(true);
    expect(client.join).not.toHaveBeenCalled();
  });

  it("disconnects a client whose token is not a string", async () => {
    const client = fakeSocket({ auth: { token: ["valid-token"] } });

    await createGateway().handleConnection(client);

    expect(client.disconnect).toHaveBeenCalledWith(true);
  });

  it("accepts a client with a valid token", async () => {
    const client = fakeSocket({ auth: { token: "valid-token" } });

    await createGateway().handleConnection(client);

    expect(client.join).toHaveBeenCalledWith("user-from-token");
    expect(client.disconnect).not.toHaveBeenCalled();
  });

  it("joins the room of the token's user, ignoring the userId given", async () => {
    const client = fakeSocket({
      auth: { token: "valid-token", userId: "someone-else" },
      query: { userId: "someone-else" },
    });

    await createGateway().handleConnection(client);

    expect(client.join).toHaveBeenCalledOnce();
    expect(client.join).toHaveBeenCalledWith("user-from-token");
  });

  it("logs the disconnection under the token's user, not the userId given", async () => {
    const log = vi.mocked(Logger.prototype.log);
    const client = fakeSocket({
      auth: { token: "valid-token", userId: "someone-else" },
    });
    const gateway = createGateway();
    await gateway.handleConnection(client);
    log.mockClear();

    gateway.handleDisconnect(client);

    expect(log).toHaveBeenCalledWith(
      expect.stringContaining("disconnected: userId=user-from-token"),
    );
    expect(JSON.stringify(log.mock.calls)).not.toContain("someone-else");
  });

  it("logs nothing when a refused client disconnects", async () => {
    const log = vi.mocked(Logger.prototype.log);
    const client = fakeSocket({ auth: { userId: "user-1" } });
    const gateway = createGateway();
    await gateway.handleConnection(client);
    log.mockClear();

    gateway.handleDisconnect(client);

    expect(log).not.toHaveBeenCalled();
  });
});

describe.each([
  ["RootNotificationGateway", rootGateway],
  ["NotificationGateway", namespaceGateway],
])("%s at the end of the access token (ADM-N19)", (_name, createGateway) => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(Logger.prototype, "log").mockImplementation(() => {});
    tokenExpiresAt = new Date(Date.now() + 60_000);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("closes the connection when the token expires, not before", async () => {
    const client = fakeSocket({ auth: { token: "valid-token" } });

    await createGateway().handleConnection(client);
    vi.advanceTimersByTime(59_999);
    expect(client.conn.close).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);

    // The transport, so that the client connects again with a new token
    expect(client.conn.close).toHaveBeenCalledOnce();
    expect(client.disconnect).not.toHaveBeenCalled();
  });

  it("forgets the end of a socket that disconnects first", async () => {
    const client = fakeSocket({ auth: { token: "valid-token" } });
    const gateway = createGateway();

    await gateway.handleConnection(client);
    gateway.handleDisconnect(client);
    vi.advanceTimersByTime(120_000);

    expect(client.conn.close).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("socket quota (NOT-06)", () => {
  beforeEach(() => {
    vi.spyOn(Logger.prototype, "log").mockImplementation(() => {});
    vi.spyOn(Logger.prototype, "warn").mockImplementation(() => {});
    vi.mocked(verifier.verifyAccess).mockClear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // Both gateways of the service, on one quota, as the module builds them
  const gateways = () => {
    const quota = new SocketQuota();
    const root = rootGateway(quota);
    return { root, namespace: new NotificationGateway(root, verifier, quota) };
  };

  const openAll = async (
    gateway: Pick<RootNotificationGateway, "handleConnection">,
    count: number,
    handshake?: Parameters<typeof fakeSocket>[0],
  ): Promise<FakeSocket[]> => {
    const clients: FakeSocket[] = [];
    for (let i = 0; i < count; i++) {
      const client = nextSocket(handshake);
      await gateway.handleConnection(client);
      clients.push(client);
    }
    return clients;
  };

  it("caps an account at 10 sockets over both namespaces", async () => {
    const { root, namespace } = gateways();
    const half = SOCKET_LIMITS.perUser / 2;
    const open = [
      ...(await openAll(root, half)),
      ...(await openAll(namespace, half)),
    ];

    const extra = nextSocket();
    await namespace.handleConnection(extra);

    expect(SOCKET_LIMITS.perUser).toBe(10);
    expect(open.every((client) => !client.disconnected)).toBe(true);
    expect(extra.disconnect).toHaveBeenCalledWith(true);
    expect(extra.join).not.toHaveBeenCalled();
    expect(Logger.prototype.warn).toHaveBeenCalledWith(
      expect.stringContaining("too many sockets for userId=user-from-token"),
    );
  });

  it("accepts a socket of the account again once one has closed", async () => {
    const { root } = gateways();
    const [first] = await openAll(root, SOCKET_LIMITS.perUser);
    if (!first) throw new Error("no socket opened");

    root.handleDisconnect(first);
    const next = nextSocket();
    await root.handleConnection(next);

    expect(next.join).toHaveBeenCalledWith("user-from-token");
  });

  it("caps an address at 100 sockets, before checking their token", async () => {
    const { root } = gateways();
    // Without a valid token: refused, but still open in this fake
    const pending = await openAll(root, SOCKET_LIMITS.perAddress, {
      auth: { token: "forged-token" },
    });
    vi.mocked(verifier.verifyAccess).mockClear();

    const extra = nextSocket();
    await root.handleConnection(extra);

    expect(SOCKET_LIMITS.perAddress).toBe(100);
    expect(pending).toHaveLength(100);
    expect(extra.disconnect).toHaveBeenCalledWith(true);
    expect(verifier.verifyAccess).not.toHaveBeenCalled();
    expect(Logger.prototype.warn).toHaveBeenCalledWith(
      expect.stringContaining("too many sockets from its address"),
    );
  });

  it("frees the address of a refused socket when it disconnects", async () => {
    const { root } = gateways();
    const refused = await openAll(root, SOCKET_LIMITS.perAddress, {
      auth: { token: "forged-token" },
    });
    for (const client of refused) root.handleDisconnect(client);

    const next = nextSocket();
    await root.handleConnection(next);

    expect(next.join).toHaveBeenCalledWith("user-from-token");
  });

  it("counts the client behind nginx, not nginx", async () => {
    const { root } = gateways();
    const behindProxy = (client: string) => ({
      auth: { token: "forged-token" },
      address: "::ffff:172.18.0.5",
      headers: { "x-forwarded-for": client },
    });
    await openAll(root, SOCKET_LIMITS.perAddress, behindProxy("198.51.100.1"));

    const other = nextSocket(behindProxy("198.51.100.2"));
    await root.handleConnection(other);
    const same = nextSocket(behindProxy("198.51.100.1"));
    await root.handleConnection(same);

    expect(verifier.verifyAccess).toHaveBeenLastCalledWith("forged-token");
    expect(vi.mocked(verifier.verifyAccess).mock.calls).toHaveLength(101);
    expect(same.disconnect).toHaveBeenCalledWith(true);
  });
});

// NOT-10: handleDisconnect runs while handleConnection waits for the check
describe("socket gone during the check of its token", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(Logger.prototype, "log").mockImplementation(() => {});
    vi.spyOn(Logger.prototype, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("keeps no room, timer or count of it", async () => {
    const quota = new SocketQuota();
    const gateway = rootGateway(quota);
    let release: (value: unknown) => void = () => {};
    const check = new Promise((resolve) => {
      release = resolve;
    });
    vi.mocked(verifier.verifyAccess).mockImplementationOnce(async () => {
      await check;
      return { userId: "user-from-token", expiresAt: tokenExpiresAt };
    });
    const client = nextSocket();

    const connecting = gateway.handleConnection(client);
    // The client leaves: socket.io marks it, then calls handleDisconnect
    (client as { disconnected: boolean }).disconnected = true;
    gateway.handleDisconnect(client);
    release(undefined);
    await connecting;

    expect(client.join).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    // Nothing left in the quota: the account still opens its 10 sockets
    for (let i = 0; i < SOCKET_LIMITS.perUser; i++) {
      expect(quota.join("user-from-token")).toBe(true);
    }
    expect(Logger.prototype.log).not.toHaveBeenCalledWith(
      expect.stringContaining("User connected"),
    );
  });

  it("keeps no timer or quota when the client disconnects during join()", async () => {
    const quota = new SocketQuota();
    const gateway = rootGateway(quota);
    let finishJoin: () => void = () => {};
    const joining = new Promise<void>((resolve) => {
      finishJoin = resolve;
    });
    const client = nextSocket();
    client.join.mockImplementationOnce(() => joining);

    const connecting = gateway.handleConnection(client);
    await vi.waitFor(() => expect(client.join).toHaveBeenCalledOnce());
    (client as { disconnected: boolean }).disconnected = true;
    gateway.handleDisconnect(client);
    finishJoin();
    await connecting;

    expect(vi.getTimerCount()).toBe(0);
    for (let i = 0; i < SOCKET_LIMITS.perUser; i++) {
      expect(quota.join("user-from-token")).toBe(true);
    }
    for (let i = 0; i < SOCKET_LIMITS.perAddress; i++) {
      expect(quota.openFrom("203.0.113.10")).toBe(true);
    }
    expect(Logger.prototype.log).not.toHaveBeenCalledWith(
      expect.stringContaining("User connected"),
    );
  });

  it("catches transient errors during handleConnection, disconnects the client, and releases quotas", async () => {
    const errorLog = vi
      .spyOn(Logger.prototype, "error")
      .mockImplementation(() => {});
    const quota = new SocketQuota();
    const gateway = rootGateway(quota);
    const client = nextSocket();
    client.join.mockRejectedValueOnce(new Error("adapter failure"));

    await expect(gateway.handleConnection(client)).resolves.toBeUndefined();

    expect(client.disconnect).toHaveBeenCalledWith(true);
    expect(errorLog).toHaveBeenCalledWith(
      expect.stringContaining("adapter failure"),
    );
    expect(vi.getTimerCount()).toBe(0);
    for (let i = 0; i < SOCKET_LIMITS.perUser; i++) {
      expect(quota.join("user-from-token")).toBe(true);
    }
    for (let i = 0; i < SOCKET_LIMITS.perAddress; i++) {
      expect(quota.openFrom("203.0.113.10")).toBe(true);
    }
  });

  it("handles non-Error rejections during handleConnection without throwing", async () => {
    const errorLog = vi
      .spyOn(Logger.prototype, "error")
      .mockImplementation(() => {});
    const gateway = rootGateway();
    const client = nextSocket();
    vi.mocked(verifier.verifyAccess).mockRejectedValueOnce("transient");

    await expect(gateway.handleConnection(client)).resolves.toBeUndefined();

    expect(client.disconnect).toHaveBeenCalledWith(true);
    expect(errorLog).toHaveBeenCalledWith(
      expect.stringContaining("unexpected error"),
    );
  });
});

describe.each([
  ["RootNotificationGateway", RootNotificationGateway],
  ["NotificationGateway", NotificationGateway],
])("%s options", (_name, gatewayClass) => {
  it("reads messages of 16 kB at most, instead of 1 MB", () => {
    const options: unknown = Reflect.getMetadata(GATEWAY_OPTIONS, gatewayClass);

    expect(SOCKET_MAX_MESSAGE_BYTES).toBe(16_384);
    expect(options).toMatchObject({ maxHttpBufferSize: 16_384 });
  });
});

describe("NotificationGateway.send", () => {
  it("emits a reduced payload to the recipient's room on both namespaces", async () => {
    const root = rootGateway();
    const gateway = new NotificationGateway(root, verifier, new SocketQuota());
    const namespace = fakeServer();
    const rootServer = fakeServer();
    setServer(gateway, namespace.server);
    setServer(root, rootServer.server);

    await gateway.send(notification());

    const payload = {
      id: "n-1",
      templateKey: "welcome",
      variables: { name: "Ana" },
      metadata: { source: "admin" },
      isRead: false,
      createdAt: new Date("2026-10-16T10:00:00Z"),
    };
    expect(namespace.to).toHaveBeenCalledWith("user-1");
    expect(namespace.emit).toHaveBeenCalledWith("notification", payload);
    expect(rootServer.to).toHaveBeenCalledWith("user-1");
    expect(rootServer.emit).toHaveBeenCalledWith("notification", payload);
    // Once per namespace: a client connected to one receives it once
    expect(namespace.emit).toHaveBeenCalledTimes(1);
    expect(rootServer.emit).toHaveBeenCalledTimes(1);
  });

  // CA-NT-18: the same example is kept in variamos_components
  // (lib/Context/notification-realtime.example.json), whose test reads it as
  // the browser receives it. A change here must be made there too.
  it("emits, once serialized, the message of the shared example", async () => {
    const example: unknown = JSON.parse(
      readFileSync(
        join(import.meta.dirname, "notification-realtime.example.json"),
        "utf8",
      ),
    );
    const gateway = namespaceGateway();
    const namespace = fakeServer();
    setServer(gateway, namespace.server);

    await gateway.send(notification());

    const [, payload] = namespace.emit.mock.calls[0] as [string, object];
    // Socket.IO sends JSON: the date arrives as an ISO text
    expect(JSON.parse(JSON.stringify(payload))).toEqual(example);
  });

  it("does not expose the recipient or the actor in the payload", async () => {
    const gateway = namespaceGateway();
    const namespace = fakeServer();
    setServer(gateway, namespace.server);

    await gateway.send(notification());

    const [, payload] = namespace.emit.mock.calls[0] as [string, object];
    expect(payload).not.toHaveProperty("recipientId");
    expect(payload).not.toHaveProperty("actorId");
  });

  it("does nothing before the servers are initialized", async () => {
    const gateway = namespaceGateway();

    await expect(gateway.send(notification())).resolves.toBeUndefined();
  });
});

describe("WebSocket handshake X-Request-Id correlation", () => {
  const validRequestId = "0f1e2d3c4b5a69788796a5b4c3d2e1f0";

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("propagates a valid handshake x-request-id into AsyncLocalStorage for connect and disconnect logs without leaking auth or cookie headers", async () => {
    const observedRequestIds: Array<string | undefined> = [];
    const logSpy = vi.spyOn(Logger.prototype, "log").mockImplementation(() => {
      observedRequestIds.push(getRequestId());
    });
    const gateway = rootGateway();
    const client = nextSocket({
      auth: { token: "valid-token" },
      headers: {
        "x-request-id": validRequestId,
        authorization: "Bearer secret-jwt",
        cookie: "session=secret-cookie",
      },
    });

    await gateway.handleConnection(client);
    gateway.handleDisconnect(client);

    expect(observedRequestIds).toEqual([validRequestId, validRequestId]);
    const logged = JSON.stringify(logSpy.mock.calls);
    expect(logged).not.toContain("secret-jwt");
    expect(logged).not.toContain("secret-cookie");
    expect(logged).not.toContain("valid-token");
  });

  it("replaces a malformed handshake x-request-id with a fresh valid UUID", async () => {
    const observedRequestIds: Array<string | undefined> = [];
    vi.spyOn(Logger.prototype, "log").mockImplementation(() => {
      observedRequestIds.push(getRequestId());
    });
    const gateway = rootGateway();
    const forged = `${validRequestId}\r\nforged=1`;
    const client = nextSocket({
      auth: { token: "valid-token" },
      headers: { "x-request-id": forged },
    });

    await gateway.handleConnection(client);
    gateway.handleDisconnect(client);

    expect(observedRequestIds).toHaveLength(2);
    expect(observedRequestIds[0]).toBe(observedRequestIds[1]);
    expect(isValidRequestId(observedRequestIds[0])).toBe(true);
    expect(observedRequestIds[0]).not.toBe(forged);
  });
});
