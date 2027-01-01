import type { LoggerService } from "@nestjs/common";
import { writeLogLine } from "./logOutput.js";
import { getRequestId } from "./requestContext.js";

type LogLevel = "info" | "warn" | "error" | "debug";

export const SERVICE_NAME = "variamos_ms_notifications";

/**
 * Extracts a NestJS logger context when passed as the trailing single-line
 * string argument. Never serializes arbitrary objects or multiline stack traces
 * as context.
 */
function extractContext(optionalParams: unknown[]): string | undefined {
  const last = optionalParams.at(-1);
  if (
    typeof last === "string" &&
    last.length > 0 &&
    !last.includes("\n") &&
    !last.includes("\r")
  ) {
    return last;
  }
  return undefined;
}

/**
 * Zero-dependency NDJSON logger implementing NestJS LoggerService.
 * Every line contains ISO timestamp, level, service name, optional context,
 * optional AsyncLocalStorage requestId, and text message coerced via String()
 * so raw Error objects, HTTP requests, headers, or secrets are never dumped.
 */
export class JsonLoggerService implements LoggerService {
  private write(
    level: LogLevel,
    message: unknown,
    optionalParams: unknown[],
  ): void {
    const context = extractContext(optionalParams);
    const requestId = getRequestId();
    const entry = {
      time: new Date().toISOString(),
      level,
      service: SERVICE_NAME,
      ...(context ? { context } : {}),
      ...(requestId ? { requestId } : {}),
      // Always coerce message to text before serializing so raw Error objects
      // or plain objects never expose internal fields (headers, SQL params, secrets).
      msg: String(message),
    };
    const stream = level === "info" || level === "debug" ? "stdout" : "stderr";
    writeLogLine(stream, `${JSON.stringify(entry)}\n`);
  }

  public log(message: unknown, ...optionalParams: unknown[]): void {
    this.write("info", message, optionalParams);
  }

  public error(message: unknown, ...optionalParams: unknown[]): void {
    this.write("error", message, optionalParams);
  }

  public warn(message: unknown, ...optionalParams: unknown[]): void {
    this.write("warn", message, optionalParams);
  }

  public debug(message: unknown, ...optionalParams: unknown[]): void {
    this.write("debug", message, optionalParams);
  }

  public verbose(message: unknown, ...optionalParams: unknown[]): void {
    this.write("debug", message, optionalParams);
  }

  public fatal(message: unknown, ...optionalParams: unknown[]): void {
    this.write("error", message, optionalParams);
  }
}
