import { type ArgumentsHost, Logger } from "@nestjs/common";
import type { HttpAdapterHost } from "@nestjs/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TemplateNotConfiguredError } from "../../Domain/Errors/NotificationErrors.js";
import { DomainErrorFilter } from "../Filters/DomainErrorFilter.js";
import { JsonLoggerService, SERVICE_NAME } from "./JsonLoggerService.js";
import { writeLogLine } from "./logOutput.js";
import { runWithRequestId } from "./requestContext.js";

vi.mock("./logOutput.js", () => ({
  writeLogLine: vi.fn(),
}));

const parseLine = (raw: unknown): Record<string, unknown> => {
  expect(typeof raw).toBe("string");
  const text = raw as string;
  expect(text.endsWith("\n")).toBe(true);
  expect(text.slice(0, -1)).not.toContain("\n");
  return JSON.parse(text) as Record<string, unknown>;
};

describe("JsonLoggerService", () => {
  const logger = new JsonLoggerService();

  beforeEach(() => {
    vi.mocked(writeLogLine).mockClear();
  });

  afterEach(() => {
    Logger.overrideLogger(true);
    vi.restoreAllMocks();
  });

  it("writes info lines as NDJSON on stdout without requestId or context when absent", () => {
    logger.log("Service ready");

    expect(writeLogLine).toHaveBeenCalledTimes(1);
    const [stream, raw] = vi.mocked(writeLogLine).mock.calls[0] ?? [];
    expect(stream).toBe("stdout");
    const entry = parseLine(raw);
    expect(entry).toMatchObject({
      level: "info",
      service: SERVICE_NAME,
      msg: "Service ready",
    });
    expect(typeof entry.time).toBe("string");
    expect("context" in entry).toBe(false);
    expect("requestId" in entry).toBe(false);
  });

  it.each([
    ["log", "info", "stdout"],
    ["debug", "debug", "stdout"],
    ["verbose", "debug", "stdout"],
    ["warn", "warn", "stderr"],
    ["error", "error", "stderr"],
    ["fatal", "error", "stderr"],
  ] as const)(
    "routes %s to %s with level %s and context",
    (method, expectedLevel, expectedStream) => {
      logger[method]("sample message", "SampleContext");

      expect(writeLogLine).toHaveBeenCalledTimes(1);
      const [stream, raw] = vi.mocked(writeLogLine).mock.calls[0] ?? [];
      expect(stream).toBe(expectedStream);
      expect(parseLine(raw)).toMatchObject({
        level: expectedLevel,
        service: SERVICE_NAME,
        context: "SampleContext",
        msg: "sample message",
      });
    },
  );

  it("automatically includes requestId from AsyncLocalStorage inside a request", () => {
    const requestId = "0f1e2d3c4b5a69788796a5b4c3d2e1f0";

    runWithRequestId(requestId, () => {
      logger.log("Handling notification", "NotificationController");
    });

    const [stream, raw] = vi.mocked(writeLogLine).mock.calls[0] ?? [];
    expect(stream).toBe("stdout");
    expect(parseLine(raw)).toMatchObject({
      level: "info",
      service: SERVICE_NAME,
      context: "NotificationController",
      requestId,
      msg: "Handling notification",
    });
  });

  it("writes a raw Error as text only, never exposing attached secrets or headers", () => {
    const error = Object.assign(new Error("Request failed"), {
      config: {
        headers: {
          authorization: "Bearer jwt-secret-value",
          cookie: "session=top-secret",
          "x-internal-token": "internal-secret-token",
        },
      },
    });

    logger.error(error, "Bootstrap");

    const [stream, raw] = vi.mocked(writeLogLine).mock.calls[0] ?? [];
    expect(stream).toBe("stderr");
    const serialized = String(raw);
    expect(serialized).not.toContain("jwt-secret-value");
    expect(serialized).not.toContain("top-secret");
    expect(serialized).not.toContain("internal-secret-token");
    expect(parseLine(raw)).toMatchObject({
      level: "error",
      service: SERVICE_NAME,
      context: "Bootstrap",
      msg: "Error: Request failed",
    });
  });

  it("writes plain objects as text, never exposing sensitive fields", () => {
    logger.warn({ password: "hunter2", authorization: "Bearer secret" });

    const [stream, raw] = vi.mocked(writeLogLine).mock.calls[0] ?? [];
    expect(stream).toBe("stderr");
    expect(String(raw)).not.toContain("hunter2");
    expect(String(raw)).not.toContain("Bearer secret");
    expect(parseLine(raw)).toMatchObject({
      level: "warn",
      service: SERVICE_NAME,
      msg: "[object Object]",
    });
  });

  it("ignores stack traces and non-string optionalParams instead of leaking them", () => {
    logger.error("Failure occurred", "Error: details\n    at file.ts:10");
    logger.error("Failure with object", { token: "leaked-token" });
    logger.error(
      "Failure with stack and context",
      "Error: stack\n    at file.ts:10",
      "TrashPurgeJob",
    );

    expect(writeLogLine).toHaveBeenCalledTimes(3);
    const first = parseLine(vi.mocked(writeLogLine).mock.calls[0]?.[1]);
    expect("context" in first).toBe(false);

    const secondRaw = String(vi.mocked(writeLogLine).mock.calls[1]?.[1]);
    expect(secondRaw).not.toContain("leaked-token");
    expect("context" in parseLine(secondRaw)).toBe(false);

    const third = parseLine(vi.mocked(writeLogLine).mock.calls[2]?.[1]);
    expect(third).toMatchObject({
      context: "TrashPurgeJob",
      msg: "Failure with stack and context",
    });
  });

  it("escapes embedded newlines so every log entry remains a single NDJSON line", () => {
    logger.log("first line\nsecond line\r\nthird line", "Gateway");

    const [, raw] = vi.mocked(writeLogLine).mock.calls[0] ?? [];
    const entry = parseLine(raw);
    expect(entry.msg).toBe("first line\nsecond line\r\nthird line");
  });

  it("captures DomainErrorFilter errors as NDJSON with context and requestId", () => {
    Logger.overrideLogger(logger);
    const reply = vi.fn();
    const httpAdapter = {
      reply,
      isHeadersSent: () => false,
    } as unknown as HttpAdapterHost["httpAdapter"];
    const filter = new DomainErrorFilter(httpAdapter);
    const response = {};
    const host = {
      getArgByIndex: () => response,
      switchToHttp: () => ({ getResponse: () => response }),
    } as unknown as ArgumentsHost;
    const requestId = "550e8400-e29b-41d4-a716-446655440000";

    runWithRequestId(requestId, () => {
      filter.catch(new TemplateNotConfiguredError("missing_tpl"), host);
    });

    expect(reply).toHaveBeenCalledOnce();
    expect(writeLogLine).toHaveBeenCalledTimes(1);
    const [stream, raw] = vi.mocked(writeLogLine).mock.calls[0] ?? [];
    expect(stream).toBe("stderr");
    expect(parseLine(raw)).toMatchObject({
      level: "error",
      service: SERVICE_NAME,
      context: "DomainErrorFilter",
      requestId,
      msg: "No notification template is configured for 'missing_tpl'",
    });
  });

  it("routes stdout and stderr lines to the matching process streams", async () => {
    const stdout = vi
      .spyOn(process.stdout, "write")
      .mockImplementation(() => true);
    const stderr = vi
      .spyOn(process.stderr, "write")
      .mockImplementation(() => true);
    const actual =
      await vi.importActual<typeof import("./logOutput.js")>("./logOutput.js");

    actual.writeLogLine("stdout", '{"level":"info"}\n');
    actual.writeLogLine("stderr", '{"level":"error"}\n');

    expect(stdout).toHaveBeenCalledWith('{"level":"info"}\n');
    expect(stderr).toHaveBeenCalledWith('{"level":"error"}\n');
  });
});
