import { isIP } from "node:net";

const PRODUCTION = "production";

/**
 * The setting the production database carries, set once by its owner:
 * ALTER DATABASE "VariamosDB" SET variamos.environment = 'production'
 * Every connection reads it, through an SSH tunnel as well (ADM-N32).
 */
export const DATABASE_ENVIRONMENT_SETTING = "variamos.environment";

/** Lets a workstation migrate and run the jobs on a remote database. */
export const ALLOW_REMOTE_WRITES_VARIABLE =
  "ALLOW_AUTOMATIC_WRITES_ON_REMOTE_DATABASE";

// The machine that runs the container, as Docker and Podman name it: the
// test compose files reach the database of the workstation this way
const CONTAINER_HOST_NAMES = new Set([
  "host.docker.internal",
  "gateway.docker.internal",
  "host.containers.internal",
]);

/**
 * A database on this machine or in the same Compose project: a loopback
 * address, localhost, the host of the container, or a service name without
 * a dot (db, postgres).
 * An address or a domain name is remote. A tunnel to a remote database
 * looks local: the setting of the database covers that case.
 */
export function isLocalDatabaseHost(host: string): boolean {
  const name = host
    .trim()
    .toLowerCase()
    .replace(/^\[(.*)\]$/, "$1");
  if (
    name === "" ||
    name === "localhost" ||
    name.endsWith(".localhost") ||
    CONTAINER_HOST_NAMES.has(name)
  ) {
    return true;
  }
  const family = isIP(name);
  if (family === 4) return name.startsWith("127.");
  if (family === 6) return name === "::1";
  return !name.includes(".");
}

/**
 * A decision that lets the service write says what it rests on, in the
 * journal before the migrations (ADM-N56, ADR-0153): a `note`, or a
 * `warning` when the variable lifts the protection.
 */
export type AutomaticWrites =
  | { allowed: true; note: string }
  | { allowed: true; warning: string }
  | { allowed: false; reason: string };

export interface DatabaseTarget {
  nodeEnv: string;
  host: string;
  /** The value of variamos.environment, null when the database has none */
  databaseEnvironment: string | null;
  /** The value of ALLOW_AUTOMATIC_WRITES_ON_REMOTE_DATABASE */
  allowRemote: string | undefined;
}

/** Why the service does not start, and what lets it start */
export interface StartRefusal {
  reason: string;
  remedy: string;
}

/**
 * Whether the service may migrate its database at start. A workstation
 * linked to the production database applied the migrations of its branch
 * there. The same rule as in variamos_ms_admin.
 * Called once refuseStart has let the service start: in production, the
 * database then says what it is.
 */
export function decideAutomaticWrites(target: DatabaseTarget): AutomaticWrites {
  if (target.nodeEnv === PRODUCTION) {
    return {
      allowed: true,
      note: `the database says it is ${JSON.stringify(target.databaseEnvironment)} (${DATABASE_ENVIRONMENT_SETTING})`,
    };
  }
  const remote = describeRemoteDatabase(target);
  if (remote !== null) {
    if (target.allowRemote === "true") {
      return {
        allowed: true,
        warning: `${remote}, and ${ALLOW_REMOTE_WRITES_VARIABLE} lets this service migrate and run its jobs on it`,
      };
    }
    return { allowed: false, reason: remote };
  }
  // A name without a dot stays local: Compose names its services so (db,
  // notifications-db), and the production database is known by its setting
  // whatever its name. The name is written in the journal, so that an alias
  // of /etc/hosts to another machine shows (ADM-N56).
  return {
    allowed: true,
    note: `the database host ${JSON.stringify(target.host)} is taken for one of this machine or of the Compose project`,
  };
}

/**
 * Why the service must not start at all, or null.
 *
 * In production, the database must say what it is (ADR-0153): without the
 * setting, NODE_ENV=production alone would let a workstation write
 * anywhere, and a production database recreated without its setting would
 * pass unseen. The variable does not lift this: the cure is to set the
 * setting.
 *
 * Outside production, on the database that says it is the production one
 * (NOT-16, ADR-0138): a container whose environment file lost NODE_ENV
 * would otherwise serve requests on a schema it did not migrate. The
 * variable that lets a workstation write to a remote database lets it start
 * there too.
 *
 * Narrower than decideAutomaticWrites: outside production, a remote
 * database without the setting still starts, without automatic writes.
 */
export function refuseStart(target: DatabaseTarget): StartRefusal | null {
  if (target.nodeEnv === PRODUCTION) {
    if (target.databaseEnvironment) return null;
    return {
      reason: `NODE_ENV is production and the database does not say what it is (no ${DATABASE_ENVIRONMENT_SETTING})`,
      remedy: `Set it on the database: 'production' on the production one, another value (development, test) on any other`,
    };
  }
  if (
    target.allowRemote === "true" ||
    target.databaseEnvironment !== PRODUCTION
  ) {
    return null;
  }
  return {
    reason: `the database says it is the production database, and NODE_ENV is ${JSON.stringify(target.nodeEnv)}, not "${PRODUCTION}"`,
    remedy: `Set NODE_ENV=production in production, or ${ALLOW_REMOTE_WRITES_VARIABLE}=true on a workstation that must reach this database`,
  };
}

function describeRemoteDatabase(target: DatabaseTarget): string | null {
  if (target.databaseEnvironment === PRODUCTION) {
    return "the database says it is the production database";
  }
  if (!isLocalDatabaseHost(target.host)) {
    return "the database host is not on this machine";
  }
  return null;
}
