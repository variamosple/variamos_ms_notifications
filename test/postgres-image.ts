// The PostgreSQL of production since 2026-12-12 (variamos_server/compose.yaml,
// ADR-0049) and of the development kit (variamos_dev_kit/compose.yaml): same
// major version, same Debian C library, hence the same sort order of texts
// (NOT-19). Pinned by the digest that production runs. Change it with them,
// never alone.
export const POSTGRES_IMAGE =
  "postgres:18.7-trixie@sha256:64c8b0d31e4ab6ea665e8426ea406a94bf52de3c05b3a4a8bf713704eefa9328";

// Stopping the container waits on Docker: it kills the container, then
// removes it with its published port and its volume. Measured on a loaded
// workstation (four suites at once), this took from 0.5 s to more than 10 s,
// the default limit of a Vitest hook: the file then failed with all its tests
// green. The end of a suite gets the same margin as its start.
export const CONTAINER_HOOK_TIMEOUT_MS = 60_000;
