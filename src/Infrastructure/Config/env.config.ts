import { z } from "zod";

// Without these the service would run on test credentials, or refuse every
// call of the admin service: in production, it does not start (EV-69)
export const REQUIRED_IN_PRODUCTION = [
  "NOTIFICATION_INTERNAL_TOKEN",
  "DATABASE_HOST",
  "DATABASE_USERNAME",
  "DATABASE_PASSWORD",
  "DATABASE_NAME",
  "VARIAMOS_PUBLIC_KEY_PATH",
] as const;

/** Strict unquoted PostgreSQL identifier pattern (up to 63 characters). */
export const SAFE_SQL_IDENTIFIER = /^[a-zA-Z_][a-zA-Z0-9_]{0,62}$/;

/**
 * Shortest internal token that will be accepted once the module secrets are
 * renewed (ADR-0079, as in the admin service); until then, a warning.
 */
export const INTERNAL_TOKEN_MIN_LENGTH = 32;

/**
 * Refuse to start, in production, on a weak internal token: shorter than
 * INTERNAL_TOKEN_MIN_LENGTH or with spaces around it (NOT-13, EV-152). Off
 * while the running token may be short: the service would not start. It is
 * turned on by a one-line change to true, once the token is renewed in both
 * services (single pass of the module secrets, EV-69); until then, the same
 * problems are warnings.
 */
export const REFUSE_WEAK_INTERNAL_TOKEN = false;

// An empty value takes the default, as an absent one does: the service read
// them with `||` before (EV-45)
const emptyAsAbsent = (value: unknown): unknown =>
  typeof value === "string" && value.trim() === "" ? undefined : value;

/**
 * The account that applies the migrations, member of the owner of the
 * tables: both or neither. Without it, the migrations run on the account of
 * the service, as before (EV-69).
 */
const MIGRATION_ACCOUNT = [
  "DATABASE_MIGRATION_USERNAME",
  "DATABASE_MIGRATION_PASSWORD",
] as const;

// A TCP port, or the default: no 0, no decimal, nothing out of range. The
// message names the rule, never the value.
const port = (fallback: number) => {
  const error = "must be a whole number from 1 to 65535";
  return z.preprocess(
    emptyAsAbsent,
    z.coerce
      .number({ error })
      .int({ error })
      .min(1, { error })
      .max(65535, { error })
      .default(fallback),
  );
};

const envSchema = z
  .object({
    NODE_ENV: z.string().optional(),
    PORT: port(3000),
    NOTIFICATION_INTERNAL_TOKEN: z.string().optional(),
    DATABASE_HOST: z.string().optional(),
    DATABASE_PORT: port(5432),
    DATABASE_USERNAME: z.string().optional(),
    DATABASE_PASSWORD: z.string().optional(),
    DATABASE_NAME: z.string().optional(),
    DATABASE_MIGRATION_USERNAME: z.preprocess(
      emptyAsAbsent,
      z.string().optional(),
    ),
    DATABASE_MIGRATION_PASSWORD: z.preprocess(
      emptyAsAbsent,
      z.string().optional(),
    ),
    // The schema of this service alone (EV-142 P1, ADR-0090): created by
    // the infrastructure, never by the service
    DATABASE_SCHEMA: z.preprocess(
      emptyAsAbsent,
      z
        .string()
        .regex(SAFE_SQL_IDENTIFIER, {
          error:
            "must be a valid SQL identifier (letters, digits and underscores, starting with a letter or underscore, at most 63 characters)",
        })
        .default("variamos_notifications"),
    ),
    VARIAMOS_PUBLIC_KEY_PATH: z.preprocess(
      emptyAsAbsent,
      z.string().optional(),
    ),
    // The default comes before the transform: zod 4 returns a default as is,
    // without running the transforms that follow it.
    DATABASE_SSL: z
      .string()
      .default("false")
      .transform((val) => val === "true"),
  })
  .superRefine((env, ctx) => {
    // One without the other: the migrations would silently run on the
    // account of the service, which may no longer change the structure
    const absent = MIGRATION_ACCOUNT.filter((name) => !env[name]);
    if (absent.length === 1) {
      ctx.addIssue({
        code: "custom",
        path: [...absent],
        message: `set ${MIGRATION_ACCOUNT.join(" and ")} together`,
      });
    }
    if (env.NODE_ENV !== "production") return;
    for (const name of REQUIRED_IN_PRODUCTION) {
      if (!env[name]?.trim()) {
        ctx.addIssue({
          code: "custom",
          path: [name],
          message: `${name} is required in production`,
        });
      }
    }
  });

export type EnvConfig = z.infer<typeof envSchema>;

/**
 * The validated configuration; throws on an invalid one. The service has
 * already stopped on it in validateEnv, so this only reads it again.
 */
export function readEnv(env: NodeJS.ProcessEnv = process.env): EnvConfig {
  return envSchema.parse(env);
}

export interface InternalTokenCheck {
  errors: string[];
  warnings: string[];
}

/**
 * What is wrong with the internal token, as errors once the refusal is on,
 * as warnings until then; never its value nor its length. The token is used
 * as it is written: a space around it is not removed but reported, since an
 * HTTP header loses it on the way and every call of the admin would answer
 * 401 (NOT-13).
 */
export function checkInternalToken(
  env: Pick<EnvConfig, "NODE_ENV" | "NOTIFICATION_INTERNAL_TOKEN">,
  refuse: boolean = REFUSE_WEAK_INTERNAL_TOKEN,
): InternalTokenCheck {
  const token = env.NOTIFICATION_INTERNAL_TOKEN;
  const production = env.NODE_ENV === "production";
  if (!token?.trim()) return { errors: [], warnings: [] };

  const problems: string[] = [];
  if (token !== token.trim()) {
    problems.push(
      "NOTIFICATION_INTERNAL_TOKEN starts or ends with a space, which an HTTP header loses",
    );
  }
  if (production && token.trim().length < INTERNAL_TOKEN_MIN_LENGTH) {
    problems.push(
      `NOTIFICATION_INTERNAL_TOKEN is shorter than ${INTERNAL_TOKEN_MIN_LENGTH.toString()} characters`,
    );
  }

  if (production && refuse) return { errors: problems, warnings: [] };
  return {
    errors: [],
    warnings: problems.map((problem) =>
      production ? `${problem}: it will be refused once renewed` : problem,
    ),
  };
}

export function validateEnv(
  refuseWeakToken: boolean = REFUSE_WEAK_INTERNAL_TOKEN,
): EnvConfig {
  const result = envSchema.safeParse(process.env);

  if (!result.success) {
    console.error(
      "Invalid environment variables:",
      z.prettifyError(result.error),
    );
    process.exit(1);
  }

  const token = checkInternalToken(result.data, refuseWeakToken);
  if (token.errors.length > 0) {
    console.error("Invalid environment variables:", token.errors.join("; "));
    process.exit(1);
  }
  for (const warning of token.warnings) {
    console.warn(warning);
  }
  return result.data;
}
