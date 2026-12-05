import { Injectable } from "@nestjs/common";

/**
 * Most sockets open at once, over both namespaces (NOT-06, EV-152): per
 * account, and per client address, which a class behind one address shares
 * (as limit_conn of nginx).
 */
export const SOCKET_LIMITS = { perUser: 10, perAddress: 100 } as const;

/** Open sockets by key, never more than the limit. */
class OpenSockets {
  private readonly counts = new Map<string, number>();

  constructor(private readonly limit: number) {}

  /** Counts one more socket of the key, or false at the limit. */
  public take(key: string): boolean {
    const count = this.counts.get(key) ?? 0;
    if (count >= this.limit) return false;
    this.counts.set(key, count + 1);
    return true;
  }

  public release(key: string): void {
    const count = this.counts.get(key) ?? 0;
    if (count <= 1) {
      this.counts.delete(key);
    } else {
      this.counts.set(key, count - 1);
    }
  }
}

/**
 * The open sockets of each address and of each user, shared by both
 * gateways: a client connected on `/` and on `/variamos_ms_notifications`
 * counts twice. Each take is released once, on disconnection.
 */
@Injectable()
export class SocketQuota {
  private readonly addresses = new OpenSockets(SOCKET_LIMITS.perAddress);
  private readonly users = new OpenSockets(SOCKET_LIMITS.perUser);

  public openFrom(address: string): boolean {
    return this.addresses.take(address);
  }

  public closeFrom(address: string): void {
    this.addresses.release(address);
  }

  public join(userId: string): boolean {
    return this.users.take(userId);
  }

  public leave(userId: string): void {
    this.users.release(userId);
  }
}
