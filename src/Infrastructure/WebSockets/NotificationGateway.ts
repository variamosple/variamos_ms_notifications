import { Injectable, Logger } from "@nestjs/common";
import {
  OnGatewayConnection,
  OnGatewayDisconnect,
  OnGatewayInit,
  WebSocketGateway,
  WebSocketServer,
} from "@nestjs/websockets";
import { Server, Socket } from "socket.io";
import { Notification } from "../../Domain/Entities/Notification.js";
import { INotificationChannel } from "../../Domain/Services/INotificationChannel.js";
import {
  AccessTokenVerifier,
  type VerifiedAccess,
} from "../Auth/AccessTokenVerifier.js";
import { corsOrigin } from "../Config/allowedOrigins.js";
import { clientAddress } from "./clientAddress.js";
import { SocketQuota } from "./SocketQuota.js";

/**
 * The room of a connecting client: the user of its access token
 * (`handshake.auth.token`), or null without a valid one. A `userId` that
 * the client gives, in `auth` or in the query, is never read (TRV-66).
 */
function resolveRoom(
  client: Socket,
  verifier: AccessTokenVerifier,
): Promise<VerifiedAccess | null> {
  const token = client.handshake.auth?.token;
  return verifier.verifyAccess(typeof token === "string" ? token : null);
}

// setTimeout takes at most 2^31 - 1 ms (about 24 days)
const LONGEST_TIMER_MS = 2_147_483_647;

/**
 * Largest message a client may send, instead of 1 MB (NOT-06): a client
 * sends nothing but its handshake, whose access token is under 1 kB.
 */
export const SOCKET_MAX_MESSAGE_BYTES = 16 * 1024;

/** The options of both namespaces. */
const GATEWAY_OPTIONS = {
  cors: {
    origin: corsOrigin,
  },
  maxHttpBufferSize: SOCKET_MAX_MESSAGE_BYTES,
};

/**
 * The connection logic of both namespaces (EV-99, CA-NT-10): a client joins
 * the room of its user, or is disconnected. Both namespaces stay, `/` and
 * `/variamos_ms_notifications`: the clients of the platform connect to one
 * or the other, and removing one would cut them off.
 */
abstract class UserRoomGateway
  implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect
{
  protected abstract readonly label: string;
  protected abstract readonly logger: Logger;

  @WebSocketServer()
  private readonly server!: Server;

  /** The end of the access token of each open socket, by socket id. */
  private readonly expiries = new Map<string, NodeJS.Timeout>();

  /** The verified user of each open socket, counted in the quota. */
  private readonly users = new Map<string, string>();

  /** The client address of each open socket, counted in the quota. */
  private readonly addresses = new Map<string, string>();

  protected constructor(
    private readonly verifier: AccessTokenVerifier,
    private readonly quota: SocketQuota,
  ) {}

  public afterInit(_server: Server): void {
    this.logger.log(
      `${this.constructor.name} (namespace: ${this.label}) initialized`,
    );
  }

  // To the room of the recipient, on this namespace only
  public emit(notification: Notification, payload: unknown): void {
    this.server?.to(notification.recipientId).emit("notification", payload);
  }

  public async handleConnection(client: Socket): Promise<void> {
    try {
      // Counted before the token is checked: sockets without a valid one are
      // limited too, while they wait
      const address = clientAddress(client.handshake);
      if (!this.quota.openFrom(address)) {
        this.logger.warn(
          `Rejected socket connection on ${this.label}: too many sockets from its address: ${client.id}`,
        );
        client.disconnect(true);
        return;
      }
      this.addresses.set(client.id, address);

      const access = await resolveRoom(client, this.verifier);
      // Gone during the check: handleDisconnect has already run, and would
      // not run again for what follows
      if (client.disconnected) {
        this.releaseConnection(client.id);
        return;
      }
      if (!access) {
        this.logger.warn(
          `Rejected socket connection on ${this.label} without a valid user: ${client.id}`,
        );
        client.disconnect(true);
        return;
      }

      const { userId, expiresAt } = access;
      if (!this.quota.join(userId)) {
        this.logger.warn(
          `Rejected socket connection on ${this.label}: too many sockets for userId=${userId}, socketId=${client.id}`,
        );
        client.disconnect(true);
        return;
      }
      this.users.set(client.id, userId);
      await client.join(userId);
      // Gone while joining the room: skip timer setup and release any
      // remaining tracking so no ghost socket or timer leaks.
      if (client.disconnected) {
        this.releaseConnection(client.id);
        return;
      }
      this.closeAtExpiry(client, expiresAt);
      this.logger.log(
        `[${this.label}] User connected: userId=${userId}, socketId=${client.id}`,
      );
    } catch (error) {
      const reason =
        error instanceof Error ? error.message : "unexpected error";
      this.logger.error(
        `[${this.label}] Error during socket connection socketId=${client.id}: ${reason}`,
      );
      this.releaseConnection(client.id);
      if (!client.disconnected) {
        client.disconnect(true);
      }
    }
  }

  /**
   * Closes the connection when its access token expires (ADM-N19): the
   * socket would otherwise stay in the room of its user for as long as it is
   * open, after the account is disabled too. The transport is closed rather
   * than the socket disconnected: socket.io clients then connect again by
   * themselves, with a new token, while a disconnect would leave them off.
   */
  private closeAtExpiry(client: Socket, expiresAt: Date): void {
    const delay = Math.min(
      Math.max(expiresAt.getTime() - Date.now(), 0),
      LONGEST_TIMER_MS,
    );
    const timer = setTimeout(() => {
      this.expiries.delete(client.id);
      this.logger.log(
        `[${this.label}] Access token expired: closing socketId=${client.id}`,
      );
      client.conn.close();
    }, delay);
    timer.unref();
    this.expiries.set(client.id, timer);
  }

  private releaseConnection(socketId: string): string | undefined {
    clearTimeout(this.expiries.get(socketId));
    this.expiries.delete(socketId);
    const address = this.addresses.get(socketId);
    if (address !== undefined) {
      this.addresses.delete(socketId);
      this.quota.closeFrom(address);
    }
    const userId = this.users.get(socketId);
    this.users.delete(socketId);
    if (userId) {
      this.quota.leave(userId);
    }
    return userId;
  }

  public handleDisconnect(client: Socket): void {
    const userId = this.releaseConnection(client.id);
    if (userId) {
      this.logger.log(
        `[${this.label}] User disconnected: userId=${userId}, socketId=${client.id}`,
      );
    }
  }
}

@Injectable()
@WebSocketGateway(GATEWAY_OPTIONS)
export class RootNotificationGateway extends UserRoomGateway {
  protected readonly label = "/";
  protected readonly logger = new Logger(RootNotificationGateway.name);

  constructor(verifier: AccessTokenVerifier, quota: SocketQuota) {
    super(verifier, quota);
  }
}

/**
 * The channel of the notifications: each one goes once to each namespace,
 * so a client connected to one of them receives it once.
 */
@Injectable()
@WebSocketGateway({
  ...GATEWAY_OPTIONS,
  namespace: "variamos_ms_notifications",
})
export class NotificationGateway
  extends UserRoomGateway
  implements INotificationChannel
{
  protected readonly label = "/variamos_ms_notifications";
  protected readonly logger = new Logger(NotificationGateway.name);

  constructor(
    private readonly rootGateway: RootNotificationGateway,
    verifier: AccessTokenVerifier,
    quota: SocketQuota,
  ) {
    super(verifier, quota);
  }

  public send(notification: Notification): Promise<void> {
    const payload = {
      id: notification.id,
      templateKey: notification.templateKey,
      variables: notification.variables,
      metadata: notification.metadata,
      isRead: notification.isRead,
      createdAt: notification.createdAt,
    };

    this.emit(notification, payload);
    this.rootGateway.emit(notification, payload);
    return Promise.resolve();
  }
}
