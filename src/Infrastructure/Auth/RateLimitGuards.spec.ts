import { Controller, Get, type INestApplication, Logger } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { Test } from "@nestjs/testing";
import { ThrottlerModule } from "@nestjs/throttler";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GetInboxUseCase } from "../../UseCases/GetInboxUseCase.js";
import { MarkAllAsReadUseCase } from "../../UseCases/MarkAllAsReadUseCase.js";
import { MarkAsReadUseCase } from "../../UseCases/MarkAsReadUseCase.js";
import { SendNotificationUseCase } from "../../UseCases/SendNotificationUseCase.js";
import { NotificationController } from "../Controllers/NotificationController.js";
import { AccessTokenVerifier } from "./AccessTokenVerifier.js";
import {
  ADDRESS_RATE_LIMIT,
  AddressThrottlerGuard,
  RATE_LIMITS,
  SkipRateLimits,
  USER_RATE_LIMIT,
  UserThrottlerGuard,
} from "./RateLimitGuards.js";
import { SkipUserAccessCheck } from "./SkipUserAccessCheck.js";
import { UserAccessGuard } from "./UserAccessGuard.js";

@Controller("limited")
class LimitedController {
  @Get()
  public get() {
    return "ok";
  }

  @Get("free")
  @SkipRateLimits()
  public free() {
    return "ok";
  }

  // Without a user: the limit per address only
  @Get("public")
  @SkipUserAccessCheck()
  public open() {
    return "ok";
  }
}

const verifier = {
  verify: async (token: string | null | undefined) =>
    token?.startsWith("token-") ? { userId: token.slice(6) } : null,
};

// Small limits for the tests; every request comes from the same address
const ADDRESS_LIMIT = 5;
const USER_LIMIT = 3;

describe("rate limit guards", () => {
  let app: INestApplication;

  beforeEach(async () => {
    vi.spyOn(Logger.prototype, "warn").mockImplementation(() => {});
    const moduleRef = await Test.createTestingModule({
      imports: [
        ThrottlerModule.forRoot([
          { ...ADDRESS_RATE_LIMIT, limit: ADDRESS_LIMIT },
          { ...USER_RATE_LIMIT, limit: USER_LIMIT },
        ]),
      ],
      controllers: [LimitedController],
      providers: [
        { provide: AccessTokenVerifier, useValue: verifier },
        { provide: APP_GUARD, useClass: AddressThrottlerGuard },
        { provide: APP_GUARD, useClass: UserAccessGuard },
        { provide: APP_GUARD, useClass: UserThrottlerGuard },
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterEach(async () => {
    await app.close();
    vi.restoreAllMocks();
  });

  const call = (path = "/limited", token?: string) => {
    const pending = request(app.getHttpServer()).get(path);
    return token ? pending.set("Authorization", `Bearer ${token}`) : pending;
  };

  const statuses = async (
    count: number,
    path = "/limited",
    token?: string,
  ): Promise<number[]> => {
    const result: number[] = [];
    for (let i = 0; i < count; i++) {
      result.push((await call(path, token)).status);
    }
    return result;
  };

  it("uses 600 requests per minute per address, 120 per user", () => {
    expect(RATE_LIMITS).toEqual([
      { name: "address", ttl: 60_000, limit: 600 },
      { name: "user", ttl: 60_000, limit: 120 },
    ]);
  });

  it("answers 429 with Retry-After above the limit of a user", async () => {
    for (let i = 0; i < USER_LIMIT; i++) {
      await call("/limited", "token-a").expect(200);
    }

    const response = await call("/limited", "token-a").expect(429);

    expect(Number(response.headers["retry-after"])).toBeGreaterThan(0);
  });

  it("counts each user of a valid token separately", async () => {
    const statusesOfA = await statuses(USER_LIMIT + 1, "/limited", "token-a");

    const statusOfB = (await call("/limited", "token-b")).status;

    expect(statusesOfA).toEqual([200, 200, 200, 429]);
    expect(statusOfB).toBe(200);
  });

  // NOT-11: the limit used to come after the token check, and never saw them
  it("counts the refused requests of an address", async () => {
    const refused = await statuses(ADDRESS_LIMIT, "/limited", "forged");

    const next = (await call("/limited", "forged")).status;

    expect(refused).toEqual(new Array(ADDRESS_LIMIT).fill(401));
    expect(next).toBe(429);
  });

  it("limits the users of one address together", async () => {
    await statuses(USER_LIMIT, "/limited", "token-a");
    await statuses(ADDRESS_LIMIT - USER_LIMIT, "/limited", "token-b");

    expect((await call("/limited", "token-c")).status).toBe(429);
  });

  it("limits a route without a user by address", async () => {
    expect(await statuses(ADDRESS_LIMIT + 1, "/limited/public")).toEqual([
      200, 200, 200, 200, 200, 429,
    ]);
  });

  it("does not limit a route marked @SkipRateLimits()", async () => {
    expect(
      await statuses(ADDRESS_LIMIT + 1, "/limited/free", "token-a"),
    ).toEqual(new Array(ADDRESS_LIMIT + 1).fill(200));
  });

  it("still enforces the address limit on POST /notifications while skipping the user limit", async () => {
    vi.stubEnv("NOTIFICATION_INTERNAL_TOKEN", "internal-secret");
    const moduleRef = await Test.createTestingModule({
      imports: [
        ThrottlerModule.forRoot([
          { ...ADDRESS_RATE_LIMIT, limit: ADDRESS_LIMIT },
          { ...USER_RATE_LIMIT, limit: USER_LIMIT },
        ]),
      ],
      controllers: [NotificationController],
      providers: [
        { provide: AccessTokenVerifier, useValue: verifier },
        {
          provide: SendNotificationUseCase,
          useValue: { execute: vi.fn().mockResolvedValue([]) },
        },
        { provide: GetInboxUseCase, useValue: { execute: vi.fn() } },
        { provide: MarkAsReadUseCase, useValue: { execute: vi.fn() } },
        { provide: MarkAllAsReadUseCase, useValue: { execute: vi.fn() } },
        { provide: APP_GUARD, useClass: AddressThrottlerGuard },
        { provide: APP_GUARD, useClass: UserAccessGuard },
        { provide: APP_GUARD, useClass: UserThrottlerGuard },
      ],
    }).compile();
    const notifApp = moduleRef.createNestApplication();
    await notifApp.init();
    try {
      const results: number[] = [];
      for (let i = 0; i < ADDRESS_LIMIT + 1; i++) {
        const res = await request(notifApp.getHttpServer())
          .post("/notifications")
          .set("x-internal-token", "wrong-token")
          .send({});
        results.push(res.status);
      }
      expect(results).toEqual([...new Array(ADDRESS_LIMIT).fill(401), 429]);
    } finally {
      await notifApp.close();
    }
  });
});
