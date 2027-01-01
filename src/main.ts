import { Logger } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { DataSource } from "typeorm";
import { AppModule } from "./app.module.js";
import { AutomaticWritesGate } from "./Infrastructure/Config/AutomaticWritesGate.js";
import { configureApplication } from "./Infrastructure/Config/configureApplication.js";
import { validateEnv } from "./Infrastructure/Config/env.config.js";
import { JsonLoggerService } from "./Infrastructure/Logging/JsonLoggerService.js";
import { prepareDatabase } from "./Infrastructure/Persistence/TypeORM/prepareDatabase.js";

const jsonLogger = new JsonLoggerService();
Logger.overrideLogger(jsonLogger);

async function bootstrap(): Promise<void> {
  const config = validateEnv();
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    logger: jsonLogger,
  });
  // No request is served on a schema that failed to migrate, nor on the
  // production database outside production. The decision is kept for the
  // background jobs, which app.listen starts
  const writes = await prepareDatabase(
    app.get(DataSource),
    process.env,
    new Logger("Database"),
  );
  app.get(AutomaticWritesGate).record(writes);
  configureApplication(app);
  await app.listen(config.PORT, "0.0.0.0");
}

// A service that cannot start stops, with the reason in its log
bootstrap().catch((error: unknown) => {
  const reason = error instanceof Error ? error.message : String(error);
  new Logger("Bootstrap").error(
    `The notification service could not start: ${reason}`,
  );
  process.exit(1);
});
