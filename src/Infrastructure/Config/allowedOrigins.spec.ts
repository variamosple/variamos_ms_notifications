import { Controller, Get, type INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { HTTP_CORS_OPTIONS, isAllowedOrigin } from "./allowedOrigins.js";

describe("isAllowedOrigin", () => {
  it.each([
    "https://app.variamos.com",
    "http://localhost:3000",
    "http://localhost",
    "http://127.0.0.1:5173",
  ])("allows %s outside production", (origin) => {
    expect(isAllowedOrigin(origin, "development")).toBe(true);
  });

  it("allows only the platform origin in production", () => {
    expect(isAllowedOrigin("https://app.variamos.com", "production")).toBe(
      true,
    );
    expect(isAllowedOrigin("http://localhost:3000", "production")).toBe(false);
    expect(isAllowedOrigin("http://localhost", "production")).toBe(false);
    expect(isAllowedOrigin("http://127.0.0.1:5173", "production")).toBe(false);
  });

  it.each([
    "https://evil.example.com",
    "http://app.variamos.com",
    "https://app.variamos.com.evil.example.com",
    "http://localhost.evil.example.com",
    "https://localhost:3000",
    "null",
  ])("refuses %s", (origin) => {
    expect(isAllowedOrigin(origin, "development")).toBe(false);
    expect(isAllowedOrigin(origin, "production")).toBe(false);
  });
});

@Controller("ping")
class PingController {
  @Get()
  public ping() {
    return "pong";
  }
}

describe("HTTP CORS options", () => {
  let app: INestApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [PingController],
    }).compile();
    app = moduleRef.createNestApplication();
    app.enableCors(HTTP_CORS_OPTIONS);
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it("allows the admin UI origin, with credentials", async () => {
    const response = await request(app.getHttpServer())
      .get("/ping")
      .set("Origin", "https://app.variamos.com");

    expect(response.headers["access-control-allow-origin"]).toBe(
      "https://app.variamos.com",
    );
    expect(response.headers["access-control-allow-credentials"]).toBe("true");
  });

  it("allows localhost outside production and refuses it in production", async () => {
    vi.stubEnv("NODE_ENV", "development");
    const devResponse = await request(app.getHttpServer())
      .get("/ping")
      .set("Origin", "http://localhost:5173");
    expect(devResponse.headers["access-control-allow-origin"]).toBe(
      "http://localhost:5173",
    );

    vi.stubEnv("NODE_ENV", "production");
    const prodResponse = await request(app.getHttpServer())
      .get("/ping")
      .set("Origin", "http://localhost:5173");
    expect(prodResponse.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("does not allow another origin", async () => {
    const response = await request(app.getHttpServer())
      .options("/ping")
      .set("Origin", "https://evil.example.com")
      .set("Access-Control-Request-Method", "GET");

    expect(response.headers["access-control-allow-origin"]).toBeUndefined();
  });
});
