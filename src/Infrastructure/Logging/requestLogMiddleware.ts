import { Logger } from "@nestjs/common";
import type { NextFunction, Request, Response } from "express";
import { getRequestId, runWithRequestId } from "./requestContext.js";

/** A response slower than this threshold is logged as a warning. */
export const SLOW_REQUEST_MS = 1000;

/** Polled by deployment checks and monitoring: never written. */
const NOT_LOGGED = new Set(["/health", "/health/"]);

const segmentsOf = (path: string): string[] => path.split("/").filter(Boolean);

const pathOf = (req: Request): string => req.originalUrl.split("?")[0] ?? "/";

/**
 * Returns the declared Express route template (for example
 * `/notifications/:id/read`) so a log line never carries a resource
 * identifier, query string, or arbitrary scanner path.
 */
function routeOf(req: Request): string {
  const route: unknown = req.route;
  const declared: unknown =
    typeof route === "object" && route !== null
      ? Reflect.get(route, "path")
      : undefined;
  if (typeof declared === "string") {
    const path = segmentsOf(pathOf(req));
    const own = segmentsOf(declared);
    const prefix = path.slice(0, Math.max(0, path.length - own.length));
    return `/${[...prefix, ...own].join("/")}`;
  }
  return req.baseUrl ? `${req.baseUrl}/*` : "(no route)";
}

/**
 * Emits one structured access log line once a response finishes or aborts:
 * method, declared route template, HTTP status (or "aborted"), and duration
 * in milliseconds. Never logs IP addresses, user IDs, headers, bodies, or
 * query strings. Request correlation is preserved into the close listener via
 * AsyncLocalStorage.
 */
export function requestLogMiddleware(
  logger: Pick<Logger, "log" | "warn" | "error"> = new Logger("Http"),
) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (NOT_LOGGED.has(pathOf(req))) {
      next();
      return;
    }
    const start = performance.now();
    const requestId = getRequestId();
    res.once("close", () => {
      const write = () => {
        const ms = Math.round(performance.now() - start);
        const sent = res.writableFinished;
        const status = sent ? String(res.statusCode) : "aborted";
        const line = `HTTP ${req.method} ${routeOf(req)} ${status} ${ms} ms`;
        if (sent && res.statusCode >= 500) {
          logger.error(line);
        } else if (!sent || ms >= SLOW_REQUEST_MS) {
          logger.warn(line);
        } else {
          logger.log(line);
        }
      };
      if (requestId) {
        runWithRequestId(requestId, write);
      } else {
        write();
      }
    });
    next();
  };
}
