import { Controller, Get, HttpStatus, Logger, Res } from "@nestjs/common";
import { InjectDataSource } from "@nestjs/typeorm";
import type { Response } from "express";
import { DataSource } from "typeorm";
import { SkipRateLimits } from "../Auth/RateLimitGuards.js";
import { SkipUserAccessCheck } from "../Auth/SkipUserAccessCheck.js";

/**
 * The commit the image was built from: APP_VERSION, set by the Dockerfile
 * from the build argument GIT_SHA that the deployment passes. "unknown"
 * outside such an image: npm_package_version is set by npm only, and the
 * container runs node directly (NOT-12).
 */
function deployedVersion(): string {
  const version = process.env.APP_VERSION?.trim();
  return version ? version : "unknown";
}

@Controller("health")
@SkipUserAccessCheck()
@SkipRateLimits()
export class HealthController {
  private readonly startTime = Date.now();
  private readonly logger = new Logger(HealthController.name);

  constructor(
    @InjectDataSource()
    private readonly dataSource: DataSource,
  ) {}

  @Get()
  async getHealth(@Res() res: Response): Promise<void> {
    const reqStart = Date.now();
    let dbStatus: "UP" | "DOWN" = "UP";
    let dbLatencyMs = 0;

    try {
      const t0 = Date.now();
      await this.dataSource.query("SELECT 1");
      dbLatencyMs = Date.now() - t0;
    } catch (error) {
      dbStatus = "DOWN";
      // The detail of the driver (host, port, user) stays in the log:
      // this route is public (T-16, CA-NT-07).
      const reason =
        error instanceof Error ? error.message : "a non-error value was thrown";
      this.logger.warn(`Database check failed: ${reason}`);
    }

    // No memory figure: os.totalmem() and os.freemem() give the host's,
    // not the container's, on a public route; the monitoring reads the
    // container's from Docker (NOT-12)
    const checks = {
      database: {
        status: dbStatus,
        latencyMs: dbLatencyMs,
      },
    };

    const overallStatus = dbStatus === "UP" ? "UP" : "DEGRADED";
    const statusCode =
      overallStatus === "UP" ? HttpStatus.OK : HttpStatus.SERVICE_UNAVAILABLE;

    res.status(statusCode).json({
      status: overallStatus,
      serviceName: "variamos_ms_notifications",
      version: deployedVersion(),
      uptimeSeconds: Math.floor((Date.now() - this.startTime) / 1000),
      timestamp: new Date().toISOString(),
      responseTimeMs: Date.now() - reqStart,
      checks,
    });
  }
}
