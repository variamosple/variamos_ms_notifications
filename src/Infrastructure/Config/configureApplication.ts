import type { NestExpressApplication } from "@nestjs/platform-express";
import { IoAdapter } from "@nestjs/platform-socket.io";
import { requestIdMiddleware } from "../Logging/requestIdMiddleware.js";
import { requestLogMiddleware } from "../Logging/requestLogMiddleware.js";
import { applyHttpHardening } from "./httpHardening.js";

/**
 * Everything main.ts sets on the application before it listens: request ID
 * correlation, HTTP access logging, HTTP hardening, the socket.io adapter
 * and the shutdown on a signal. The e2e tests build their application with
 * it too, so that they test the service as it runs.
 */
export function configureApplication(app: NestExpressApplication): void {
  app.use(requestIdMiddleware());
  app.use(requestLogMiddleware());
  applyHttpHardening(app);
  app.useWebSocketAdapter(new IoAdapter(app));
  // docker stop sends SIGTERM to node, process 1, which ignored it: Docker
  // killed the service after 10 s, its sockets and database left open.
  // Nest now closes the server, socket.io and TypeORM, then exits
  app.enableShutdownHooks(["SIGTERM", "SIGINT"]);
}
