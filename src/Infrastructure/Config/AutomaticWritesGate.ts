import { Injectable } from "@nestjs/common";
import type { AutomaticWrites } from "./automaticWrites.js";

/**
 * The decision of the start on the database (ADM-N32, NOT-03), for the
 * background jobs: main.ts records it before the application starts them.
 * Closed until then, so that a job never writes on a database the start
 * has not checked.
 */
@Injectable()
export class AutomaticWritesGate {
  private decision: AutomaticWrites = {
    allowed: false,
    reason: "the start has not checked the database",
  };

  public record(decision: AutomaticWrites): void {
    this.decision = decision;
  }

  public get current(): AutomaticWrites {
    return this.decision;
  }
}
