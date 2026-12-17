import { Body, Controller, Get, Post, Req } from "@nestjs/common";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyHttpHardening } from "./httpHardening.js";

@Controller("probe")
class ProbeController {
  @Get("ip")
  public ip(@Req() req: { ip?: string }) {
    return { ip: req.ip };
  }

  @Post("echo")
  public echo(@Body() body: unknown) {
    return { received: body !== undefined };
  }
}

describe("applyHttpHardening", () => {
  let app: NestExpressApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [ProbeController],
    }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>();
    applyHttpHardening(app);
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it("sends the helmet security headers", async () => {
    const response = await request(app.getHttpServer()).get("/probe/ip");

    expect(response.headers["x-content-type-options"]).toBe("nosniff");
    expect(response.headers["x-powered-by"]).toBeUndefined();
  });

  // Every header helmet sends, with its value, as read on the started
  // service with helmet 8.3.0: a new major version of helmet that changes
  // one of them fails here, instead of changing the answers unseen
  it("sends exactly the security headers of helmet's defaults", async () => {
    const response = await request(app.getHttpServer()).get("/probe/ip");

    expect(response.headers).toMatchObject({
      "content-security-policy":
        "default-src 'self';base-uri 'self';font-src 'self' https: data:;" +
        "form-action 'self';frame-ancestors 'self';img-src 'self' data:;" +
        "object-src 'none';script-src 'self';script-src-attr 'none';" +
        "style-src 'self' https: 'unsafe-inline';upgrade-insecure-requests",
      "cross-origin-opener-policy": "same-origin",
      "cross-origin-resource-policy": "same-origin",
      "origin-agent-cluster": "?1",
      "referrer-policy": "no-referrer",
      "strict-transport-security": "max-age=31536000; includeSubDomains",
      "x-content-type-options": "nosniff",
      "x-dns-prefetch-control": "off",
      "x-download-options": "noopen",
      "x-frame-options": "SAMEORIGIN",
      "x-permitted-cross-domain-policies": "none",
      "x-xss-protection": "0",
    });
    // And no other security header, such as Cross-Origin-Embedder-Policy
    // or Permissions-Policy, which helmet leaves off
    expect(
      Object.keys(response.headers)
        .filter((name) =>
          /^(x-|cross-origin-|content-security-|origin-agent-|referrer-|strict-transport-|permissions-)/.test(
            name,
          ),
        )
        .sort((a, b) => a.localeCompare(b)),
    ).toEqual([
      "content-security-policy",
      "cross-origin-opener-policy",
      "cross-origin-resource-policy",
      "origin-agent-cluster",
      "referrer-policy",
      "strict-transport-security",
      "x-content-type-options",
      "x-dns-prefetch-control",
      "x-download-options",
      "x-frame-options",
      "x-permitted-cross-domain-policies",
      "x-xss-protection",
    ]);
  });

  it("answers 413 for a JSON body above 100 kB", async () => {
    const response = await request(app.getHttpServer())
      .post("/probe/echo")
      .set("Content-Type", "application/json")
      .send(JSON.stringify({ text: "x".repeat(101 * 1024) }));
    expect(response.status).toBe(413);
  });

  it("accepts a JSON body below the limit", async () => {
    const response = await request(app.getHttpServer())
      .post("/probe/echo")
      .send({ text: "x".repeat(50 * 1024) });
    expect(response.status).toBe(201);
  });

  it("reads the client address forwarded by a proxy on a private address", async () => {
    // supertest connects from 127.0.0.1, a trusted (loopback) proxy address
    const response = await request(app.getHttpServer())
      .get("/probe/ip")
      .set("X-Forwarded-For", "203.0.113.7");

    expect(response.body.ip).toBe("203.0.113.7");
  });
});
