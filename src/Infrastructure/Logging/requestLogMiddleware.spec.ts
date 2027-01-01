import { EventEmitter } from "node:events";
import type { Request, Response } from "express";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getRequestId, runWithRequestId } from "./requestContext.js";
import {
  requestLogMiddleware,
  SLOW_REQUEST_MS,
} from "./requestLogMiddleware.js";

interface FakeRes extends EventEmitter {
  statusCode: number;
  writableFinished: boolean;
}

const fakeReq = (
  overrides: Partial<{
    method: string;
    originalUrl: string;
    baseUrl: string;
    route: { path?: unknown };
  }> = {},
): Request =>
  ({
    method: "GET",
    originalUrl: "/notifications/123?page=1&secret=abc",
    baseUrl: "",
    route: { path: "/notifications/:id" },
    ...overrides,
  }) as unknown as Request;

const fakeRes = (statusCode = 200, writableFinished = true): FakeRes =>
  Object.assign(new EventEmitter(), { statusCode, writableFinished });

describe("requestLogMiddleware", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each(["/health", "/health/", "/health?probe=1"])(
    "skips logging for %s",
    (originalUrl) => {
      const logger = { log: vi.fn(), warn: vi.fn(), error: vi.fn() };
      const middleware = requestLogMiddleware(logger);
      const res = fakeRes(200, true);
      const next = vi.fn();

      middleware(fakeReq({ originalUrl }), res as unknown as Response, next);
      res.emit("close");

      expect(next).toHaveBeenCalledOnce();
      expect(logger.log).not.toHaveBeenCalled();
      expect(logger.warn).not.toHaveBeenCalled();
      expect(logger.error).not.toHaveBeenCalled();
    },
  );

  it("logs the declared route template without resource ID or query string and keeps requestId", () => {
    const requestId = "0f1e2d3c4b5a69788796a5b4c3d2e1f0";
    let observedRequestId: string | undefined;
    const logger = {
      log: vi.fn((_message: string) => {
        observedRequestId = getRequestId();
      }),
      warn: vi.fn(),
      error: vi.fn(),
    };
    const middleware = requestLogMiddleware(logger);
    const res = fakeRes(200, true);

    runWithRequestId(requestId, () => {
      middleware(fakeReq(), res as unknown as Response, vi.fn());
    });
    // Close fires outside the original runWithRequestId stack frame
    res.emit("close");

    expect(logger.log).toHaveBeenCalledExactlyOnceWith(
      expect.stringMatching(/^HTTP GET \/notifications\/:id 200 \d+ ms$/),
    );
    expect(String(logger.log.mock.calls[0]?.[0])).not.toContain("123");
    expect(String(logger.log.mock.calls[0]?.[0])).not.toContain("secret=abc");
    expect(observedRequestId).toBe(requestId);
  });

  it("logs 5xx responses as errors", () => {
    const logger = { log: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const middleware = requestLogMiddleware(logger);
    const res = fakeRes(500, true);

    middleware(
      fakeReq({
        method: "POST",
        originalUrl: "/notifications",
        route: { path: "/notifications" },
      }),
      res as unknown as Response,
      vi.fn(),
    );
    res.emit("close");

    expect(logger.error).toHaveBeenCalledExactlyOnceWith(
      expect.stringMatching(/^HTTP POST \/notifications 500 \d+ ms$/),
    );
    expect(logger.log).not.toHaveBeenCalled();
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it("logs aborted requests as warnings", () => {
    const logger = { log: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const middleware = requestLogMiddleware(logger);
    const res = fakeRes(200, false);

    middleware(fakeReq(), res as unknown as Response, vi.fn());
    res.emit("close");

    expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
      expect.stringMatching(/^HTTP GET \/notifications\/:id aborted \d+ ms$/),
    );
  });

  it("logs slow responses as warnings", () => {
    const now = vi
      .spyOn(performance, "now")
      .mockReturnValueOnce(100)
      .mockReturnValueOnce(100 + SLOW_REQUEST_MS);
    const logger = { log: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const middleware = requestLogMiddleware(logger);
    const res = fakeRes(200, true);

    middleware(fakeReq(), res as unknown as Response, vi.fn());
    res.emit("close");

    expect(now).toHaveBeenCalledTimes(2);
    expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
      `HTTP GET /notifications/:id 200 ${SLOW_REQUEST_MS} ms`,
    );
  });

  it("falls back to baseUrl/* or (no route) when no route matched", () => {
    const logger = { log: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const middleware = requestLogMiddleware(logger);

    const resUnmatched = fakeRes(404, true);
    middleware(
      fakeReq({ originalUrl: "/unknown/secret-path", route: undefined }),
      resUnmatched as unknown as Response,
      vi.fn(),
    );
    resUnmatched.emit("close");

    const resRouter = fakeRes(404, true);
    middleware(
      fakeReq({
        originalUrl: "/notifications/unknown",
        baseUrl: "/notifications",
        route: undefined,
      }),
      resRouter as unknown as Response,
      vi.fn(),
    );
    resRouter.emit("close");

    expect(logger.log).toHaveBeenNthCalledWith(
      1,
      expect.stringMatching(/^HTTP GET \(no route\) 404 \d+ ms$/),
    );
    expect(logger.log).toHaveBeenNthCalledWith(
      2,
      expect.stringMatching(/^HTTP GET \/notifications\/\* 404 \d+ ms$/),
    );
  });
});
