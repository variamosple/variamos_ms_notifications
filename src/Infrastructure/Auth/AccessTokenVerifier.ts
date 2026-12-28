import { createPublicKey, type KeyObject } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { Injectable, Logger, type OnModuleInit } from "@nestjs/common";
import { type JWTPayload, jwtVerify } from "jose";
import type { Principal } from "../../Domain/Entities/Principal.js";

// Shared with variamos_ms_admin, which issues the tokens (ADR-0001,
// ADR-0126). Changing one value breaks every token.
export const ACCESS_TOKEN_ISSUER = "variamos_ms_admin";
export const ACCESS_TOKEN_AUDIENCE = "variamos_ms_notifications";

// RS256 with the session key of the admin, and a critical header that tells
// an access token from a session token (ADR-0126). This service holds the
// public key only: it cannot make a token (NOT-01).
export const ACCESS_TOKEN_USE_HEADER = "variamos_use";
export const ACCESS_TOKEN_USE = "notifications";

/** The file of the admin public key, as in the other services. */
export const PUBLIC_KEY_PATH_VARIABLE = "VARIAMOS_PUBLIC_KEY_PATH";

// Issued tokens live 15 minutes; bound accepted age and allow modest clock skew.
const ACCESS_TOKEN_MAX_AGE = "16m";
const ACCESS_TOKEN_CLOCK_TOLERANCE_SECONDS = 30;

/** Token of an `Authorization: Bearer <token>` header, if any. */
export function bearerToken(header: unknown): string | null {
  if (typeof header !== "string") return null;
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  return match?.[1] ?? null;
}

/** A verified access token: its user, and when it stops being valid. */
export interface VerifiedAccess {
  userId: string;
  expiresAt: Date;
}

/** A key refused by this verifier, with a reason that names no value. */
class KeyProblem extends Error {}

/** Why a key cannot verify: a code or a name, never the key or its path. */
const keyProblem = (error: unknown): string => {
  if (error instanceof KeyProblem) return error.message;
  if (error instanceof Error) {
    return "code" in error && typeof error.code === "string"
      ? error.code
      : error.name;
  }
  return "unknown error";
};

@Injectable()
export class AccessTokenVerifier implements OnModuleInit {
  private readonly logger = new Logger(AccessTokenVerifier.name);
  // undefined: not read yet; null: refused, until the service restarts
  private publicKey: KeyObject | null | undefined;

  /**
   * The public key is read at start-up, so that the log says it at once.
   * In production, refuse to start without a usable key instead of serving
   * /health UP while rejecting every user token with 401.
   */
  public onModuleInit(): void {
    const key = this.signedFormKey();
    if (!key && process.env.NODE_ENV === "production") {
      throw new Error(
        "Cannot start in production without a usable admin public key",
      );
    }
  }

  /**
   * Returns the user of a valid access token, or null for a missing,
   * expired, forged or foreign token.
   */
  public async verify(
    token: string | null | undefined,
  ): Promise<Principal | null> {
    const access = await this.verifyAccess(token);
    return access ? { userId: access.userId } : null;
  }

  /**
   * The user of a valid access token and the moment it expires: a socket
   * holds its room until then only (ADM-N19). A token without expiry is
   * refused, as a missing, expired, forged or foreign one. Only RS256 with
   * the admin public key is accepted: the former HS256 form, whose key was
   * derived from the internal token, is refused (ADR-0126, step 4).
   */
  public async verifyAccess(
    token: string | null | undefined,
  ): Promise<VerifiedAccess | null> {
    if (!token) return null;
    const payload = await this.verifySigned(token);
    return typeof payload?.sub === "string" &&
      payload.sub !== "" &&
      typeof payload.exp === "number"
      ? { userId: payload.sub, expiresAt: new Date(payload.exp * 1000) }
      : null;
  }

  /**
   * The token, checked with the admin public key alone (ADR-0126). A session
   * token, signed with the same key, has neither the audience nor the
   * critical header: it is refused.
   */
  private async verifySigned(token: string): Promise<JWTPayload | null> {
    const key = this.signedFormKey();
    if (!key) return null;
    try {
      const { payload, protectedHeader } = await jwtVerify(token, key, {
        issuer: ACCESS_TOKEN_ISSUER,
        audience: ACCESS_TOKEN_AUDIENCE,
        algorithms: ["RS256"],
        crit: { [ACCESS_TOKEN_USE_HEADER]: true },
        requiredClaims: ["exp", "iat", "sub"],
        maxTokenAge: ACCESS_TOKEN_MAX_AGE,
        clockTolerance: ACCESS_TOKEN_CLOCK_TOLERANCE_SECONDS,
      });
      const critical = protectedHeader.crit ?? [];
      return critical.includes(ACCESS_TOKEN_USE_HEADER) &&
        protectedHeader[ACCESS_TOKEN_USE_HEADER] === ACCESS_TOKEN_USE
        ? payload
        : null;
    } catch {
      return null;
    }
  }

  /**
   * The admin public key, read once from VARIAMOS_PUBLIC_KEY_PATH. A key
   * that is missing, unreadable, not RSA, or private is logged once, by an
   * error code or name, never its content or its path: every access token
   * is then refused until the service restarts.
   */
  private signedFormKey(): KeyObject | null {
    if (this.publicKey !== undefined) return this.publicKey;
    try {
      const keyPath = (process.env[PUBLIC_KEY_PATH_VARIABLE] ?? "").trim();
      if (!keyPath) {
        throw new KeyProblem(`${PUBLIC_KEY_PATH_VARIABLE} is not set`);
      }
      const pem = readFileSync(path.resolve(process.cwd(), keyPath), "utf8");
      // A private key would let this service sign tokens (NOT-01)
      if (pem.includes("PRIVATE KEY")) {
        throw new KeyProblem("a private key, not a public one");
      }
      const key = createPublicKey(pem);
      if (key.asymmetricKeyType !== "rsa") {
        throw new KeyProblem("not an RSA key");
      }
      this.publicKey = key;
      this.logger.log(
        "Signed access tokens are verified with the admin public key",
      );
    } catch (error) {
      this.publicKey = null;
      this.logger.error(
        `Access tokens are refused: the admin public key cannot be used (${keyProblem(error)})`,
      );
    }
    return this.publicKey;
  }
}
