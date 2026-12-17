import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    // Variables and globals stubbed by vi.stubEnv and vi.stubGlobal come back
    // after each test, whatever the test does (EV-53)
    unstubEnvs: true,
    unstubGlobals: true,
    // Files and tests run in a random order (EV-94, ADR-0157): a test that
    // counts on what another one left fails. The run prints its seed at the
    // top ("Running tests with seed"); `npm test -- --sequence.seed=N`
    // runs that order again, to find the cause and repair it.
    sequence: { shuffle: true },
    exclude: [...configDefaults.exclude, "**/dist/**", "**/test/**"],
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
      // lcov for SonarCloud, beside the reports of Vitest by default
      reporter: ["text", "html", "clover", "json", "lcov"],
      // Start-up, Nest modules and the TypeORM classes that need a database
      // (entities, migrations, repositories, mappers) are checked by the
      // integration and e2e tests (test:e2e, Docker), not by these. The
      // configuration and the start-up guards (prepareDatabase, schema and
      // options) have unit tests and are measured (NOT-22).
      exclude: [
        "**/*.d.ts",
        "**/*.spec.ts",
        "src/main.ts",
        "**/*.module.ts",
        "src/Infrastructure/Persistence/TypeORM/Entities/**",
        "src/Infrastructure/Persistence/TypeORM/Migrations/**",
        "src/Infrastructure/Persistence/TypeORM/Repositories/**",
        "src/Infrastructure/Persistence/TypeORM/Mappers/**",
      ],
      // Just under the measure of 2026-12-11, configuration and start-up
      // guards included (98.21 / 95.1 / 98.73 / 98.33, NOT-22).
      // Raise them, never lower them (T-17).
      thresholds: {
        statements: 97,
        branches: 94,
        functions: 97,
        lines: 97,
      },
    },
  },
});
