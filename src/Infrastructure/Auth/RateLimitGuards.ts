import { type ExecutionContext, Injectable } from "@nestjs/common";
import {
  SkipThrottle,
  ThrottlerGuard,
  type ThrottlerLimitDetail,
} from "@nestjs/throttler";
import type { RequestWithPrincipal } from "./UserAccessGuard.js";

/**
 * Two limits, in this order around UserAccessGuard (NOT-11, EV-152):
 * - per client address, before the access token is checked: it counts the
 *   requests that are refused too, and a class behind one address shares it;
 * - per user, after the check: one account cannot use the whole address.
 */
export const ADDRESS_RATE_LIMIT = { name: "address", ttl: 60_000, limit: 600 };
export const USER_RATE_LIMIT = { name: "user", ttl: 60_000, limit: 120 };

/** Both limits, for ThrottlerModule.forRoot. */
export const RATE_LIMITS = [ADDRESS_RATE_LIMIT, USER_RATE_LIMIT];

/**
 * A route out of both limits: the health check and the internal route of the
 * admin. A bare @SkipThrottle() names the "default" limit only.
 */
export const SkipRateLimits = (): MethodDecorator & ClassDecorator =>
  SkipThrottle({
    [ADDRESS_RATE_LIMIT.name]: true,
    [USER_RATE_LIMIT.name]: true,
  });

/** A ThrottlerGuard that applies one of the configured limits only. */
abstract class OneLimitGuard extends ThrottlerGuard {
  protected abstract readonly limitName: string;

  public override async onModuleInit(): Promise<void> {
    await super.onModuleInit();
    this.throttlers = this.throttlers.filter(
      (throttler) => throttler.name === this.limitName,
    );
  }

  /**
   * A named limit sends Retry-After-<name>; the 429 keeps the standard
   * Retry-After too, as when the service had one unnamed limit.
   */
  protected override throwThrottlingException(
    context: ExecutionContext,
    detail: ThrottlerLimitDetail,
  ): Promise<void> {
    const { res } = this.getRequestResponse(context);
    this.setResponseHeader(res, "Retry-After", detail.timeToBlockExpire);
    return super.throwThrottlingException(context, detail);
  }
}

/**
 * The limit per client address (req.ip, behind nginx as trusted in
 * httpHardening.ts), for every request: before UserAccessGuard.
 */
@Injectable()
export class AddressThrottlerGuard extends OneLimitGuard {
  protected readonly limitName = ADDRESS_RATE_LIMIT.name;
}

/**
 * The limit per user, after UserAccessGuard, which sets the user. A route
 * without one (marked @SkipUserAccessCheck) has the address limit only.
 */
@Injectable()
export class UserThrottlerGuard extends OneLimitGuard {
  protected readonly limitName = USER_RATE_LIMIT.name;

  protected override shouldSkip(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<RequestWithPrincipal>();
    return Promise.resolve(!request.principal);
  }

  protected override getTracker(
    request: RequestWithPrincipal,
  ): Promise<string> {
    return Promise.resolve(`user:${request.principal?.userId ?? ""}`);
  }
}
