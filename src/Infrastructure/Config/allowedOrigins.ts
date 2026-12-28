const PRODUCTION_ORIGINS: readonly (string | RegExp)[] = [
  "https://app.variamos.com",
];

const LOCAL_ORIGINS: readonly (string | RegExp)[] = [
  /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/,
];

function allowedOriginsFor(
  nodeEnv: string | undefined,
): readonly (string | RegExp)[] {
  return nodeEnv === "production"
    ? PRODUCTION_ORIGINS
    : [...PRODUCTION_ORIGINS, ...LOCAL_ORIGINS];
}

/**
 * Browser origins allowed to call the service (HTTP CORS and WebSocket).
 * In production only the platform origin is accepted; localhost origins are
 * added outside production for local development and automated tests.
 */
export function isAllowedOrigin(
  origin: string,
  nodeEnv: string | undefined = process.env.NODE_ENV,
): boolean {
  return allowedOriginsFor(nodeEnv).some((allowed) =>
    typeof allowed === "string" ? allowed === origin : allowed.test(origin),
  );
}

/**
 * Dynamic CORS origin check shared by Express and Socket.IO so NODE_ENV is
 * evaluated per request rather than frozen at module load time.
 */
export function corsOrigin(
  origin: string | undefined,
  callback: (error: Error | null, allow?: boolean) => void,
): void {
  if (!origin || isAllowedOrigin(origin)) {
    callback(null, true);
    return;
  }
  callback(null, false);
}

/** CORS options of the HTTP API, used by main.ts. */
export const HTTP_CORS_OPTIONS = {
  origin: corsOrigin,
  methods: "GET,HEAD,PUT,PATCH,POST,DELETE,OPTIONS",
  credentials: true,
};
