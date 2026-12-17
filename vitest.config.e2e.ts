import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["test/**/*.e2e.spec.ts", "test/**/*.integration.spec.ts"],
    // A random order, as the unit tests (EV-94, ADR-0157): each test builds
    // the schemas and databases it reads. `npm run test:e2e --
    // --sequence.seed=N` runs the order of a failed run again.
    sequence: { shuffle: true },
    exclude: [...configDefaults.exclude, "**/dist/**"],
  },
});
