import { Controller, Get } from "@nestjs/common";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getRequestId, isValidRequestId } from "./requestContext.js";
import { requestIdMiddleware } from "./requestIdMiddleware.js";

const NGINX_ID = "0f1e2d3c4b5a69788796a5b4c3d2e1f0";
const UUID_ID = "550e8400-e29b-41d4-a716-446655440000";

@Controller("probe")
class ProbeController {
  @Get("id")
  public async id() {
    await Promise.resolve();
    return { requestId: getRequestId() };
  }
}

describe("requestIdMiddleware", () => {
  let app: NestExpressApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [ProbeController],
    }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>();
    app.use(requestIdMiddleware());
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it.each([
    ["nginx 32-hex", NGINX_ID],
    ["lowercase UUID", UUID_ID],
  ])(
    "echoes a valid %s header and binds it to AsyncLocalStorage",
    async (_label, id) => {
      const response = await request(app.getHttpServer())
        .get("/probe/id")
        .set("x-request-id", id)
        .expect(200);

      expect(response.headers["x-request-id"]).toBe(id);
      expect(response.body).toEqual({ requestId: id });
    },
  );

  it("generates a fresh UUID when X-Request-Id is missing", async () => {
    const response = await request(app.getHttpServer())
      .get("/probe/id")
      .expect(200);

    const header = response.headers["x-request-id"];
    expect(isValidRequestId(header)).toBe(true);
    expect(response.body).toEqual({ requestId: header });
  });

  it.each([
    ["uppercase", "0F1E2D3C4B5A69788796A5B4C3D2E1F0"],
    ["forged suffix", `${NGINX_ID} injected=1`],
    ["too short", "abc123"],
  ])(
    "replaces a malformed (%s) X-Request-Id with a fresh UUID",
    async (_label, badId) => {
      const response = await request(app.getHttpServer())
        .get("/probe/id")
        .set("x-request-id", badId)
        .expect(200);

      const header = response.headers["x-request-id"];
      expect(isValidRequestId(header)).toBe(true);
      expect(header).not.toBe(badId);
      expect(response.body).toEqual({ requestId: header });
    },
  );

  it("isolates concurrent requests with different correlation IDs", async () => {
    const [first, second] = await Promise.all([
      request(app.getHttpServer())
        .get("/probe/id")
        .set("x-request-id", NGINX_ID)
        .expect(200),
      request(app.getHttpServer())
        .get("/probe/id")
        .set("x-request-id", UUID_ID)
        .expect(200),
    ]);

    expect(first.headers["x-request-id"]).toBe(NGINX_ID);
    expect(first.body).toEqual({ requestId: NGINX_ID });
    expect(second.headers["x-request-id"]).toBe(UUID_ID);
    expect(second.body).toEqual({ requestId: UUID_ID });
  });
});
