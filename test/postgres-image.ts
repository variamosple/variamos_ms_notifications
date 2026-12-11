// The PostgreSQL of production (variamos_server/compose.yaml) and of the
// development kit (variamos_dev_kit/compose.yaml): same major version, same
// Debian C library, hence the same sort order of texts (NOT-19). Change it
// with them, never alone.
export const POSTGRES_IMAGE = "postgres:14.25-bookworm";
