import { Logger } from "@nestjs/common";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mock } from "vitest-mock-extended";
import type { PurgeTrashUseCase } from "../../UseCases/PurgeTrashUseCase.js";
import { AutomaticWritesGate } from "../Config/AutomaticWritesGate.js";
import { TrashPurgeJob } from "./TrashPurgeJob.js";

const SCHEDULE = { firstRunMs: 1_000, everyMs: 10_000 };

/** The gate as main.ts leaves it after a start that allowed the writes */
const allowed = (): AutomaticWritesGate => {
  const gate = new AutomaticWritesGate();
  gate.record({ allowed: true, note: 'the database says it is "test"' });
  return gate;
};

describe("TrashPurgeJob", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("purges after the start, then at each interval, until shutdown", async () => {
    const purge = mock<PurgeTrashUseCase>();
    purge.execute.mockResolvedValue(0);
    const job = new TrashPurgeJob(purge, SCHEDULE, allowed());

    job.onApplicationBootstrap();
    await vi.advanceTimersByTimeAsync(999);
    expect(purge.execute).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(purge.execute).toHaveBeenCalledTimes(2);

    job.onApplicationShutdown();
    await vi.advanceTimersByTimeAsync(50_000);
    expect(purge.execute).toHaveBeenCalledTimes(2);
  });

  it("logs what it deleted, and goes on after a failure", async () => {
    const log = vi.spyOn(Logger.prototype, "log").mockImplementation(() => {});
    const error = vi
      .spyOn(Logger.prototype, "error")
      .mockImplementation(() => {});
    const purge = mock<PurgeTrashUseCase>();
    purge.execute
      .mockRejectedValueOnce(new Error("database down"))
      .mockResolvedValueOnce(3);
    const job = new TrashPurgeJob(purge, SCHEDULE, allowed());

    job.onApplicationBootstrap();
    await vi.advanceTimersByTimeAsync(1_000);
    await vi.advanceTimersByTimeAsync(10_000);
    job.onApplicationShutdown();

    expect(error).toHaveBeenCalledWith(
      "Could not empty the old trash",
      expect.stringContaining("database down"),
    );
    expect(log).toHaveBeenCalledWith(
      "Deleted 3 notification(s) in the trash for more than 30 days.",
    );
  });

  it("logs a failure that is not an Error without its value", async () => {
    const error = vi
      .spyOn(Logger.prototype, "error")
      .mockImplementation(() => {});
    const purge = mock<PurgeTrashUseCase>();
    purge.execute.mockRejectedValue("a string thrown");
    const job = new TrashPurgeJob(purge, SCHEDULE, allowed());

    await job.run();

    expect(error).toHaveBeenCalledWith(
      "Could not empty the old trash",
      "unknown failure",
    );
  });

  it("plans no next purge when the application stops during one", async () => {
    let finish: (deleted: number) => void = () => {};
    const purge = mock<PurgeTrashUseCase>();
    purge.execute.mockImplementation(
      () =>
        new Promise<number>((resolve) => {
          finish = resolve;
        }),
    );
    const job = new TrashPurgeJob(purge, SCHEDULE, allowed());

    job.onApplicationBootstrap();
    await vi.advanceTimersByTimeAsync(1_000);
    job.onApplicationShutdown();
    finish(0);
    await vi.advanceTimersByTimeAsync(50_000);

    expect(purge.execute).toHaveBeenCalledTimes(1);
  });

  it("plans no purge when the start refused to write on the database", async () => {
    const warn = vi
      .spyOn(Logger.prototype, "warn")
      .mockImplementation(() => {});
    const purge = mock<PurgeTrashUseCase>();
    purge.execute.mockResolvedValue(0);
    const gate = new AutomaticWritesGate();
    gate.record({
      allowed: false,
      reason: "the database says it is the production database",
    });
    const job = new TrashPurgeJob(purge, SCHEDULE, gate);

    job.onApplicationBootstrap();
    await vi.advanceTimersByTimeAsync(100_000);

    expect(purge.execute).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(
      "No trash purge: the database says it is the production database.",
    );
    job.onApplicationShutdown();
  });

  it("plans no purge when the start has not checked the database", async () => {
    vi.spyOn(Logger.prototype, "warn").mockImplementation(() => {});
    const purge = mock<PurgeTrashUseCase>();
    const job = new TrashPurgeJob(purge, SCHEDULE, new AutomaticWritesGate());

    job.onApplicationBootstrap();
    await vi.advanceTimersByTimeAsync(100_000);

    expect(purge.execute).not.toHaveBeenCalled();
  });
});
