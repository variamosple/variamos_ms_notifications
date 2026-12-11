import { createPublicKey, hkdfSync, type KeyObject } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { Injectable, Logger, type OnModuleInit } from "@nestjs/common";
import { decodeProtectedHeader, type JWTPayload, jwtVerify } from "jose";
import type { Principal } from "../../Domain/Entities/Principal.js";

// Shared with variamos_ms_admin, which issues the tokens (ADR-0001,
// ADR-0126). Changing one value breaks every token.
export const ACCESS_TOKEN_ISSUER = "variamos_ms_admin";
export const ACCESS_TOKEN_AUDIENCE = "variamos_ms_notifications";
const KEY_SALT = "variamos-notifications";
const KEY_INFO = "user-access-token:v1";

// Signed form (ADR-0126): RS256 with the session key of the admin, and a
// critical header that tells an access token from a session token.
export const ACCESS_TOKEN_USE_HEADER = "variamos_use";
export const ACCESS_TOKEN_USE = "notifications";

/** The file of the admin public key, as in the other services. */
export const PUBLIC_KEY_PATH_VARIABLE = "VARIAMOS_PUBLIC_KEY_PATH";

/**
 * Verification key derived from the internal token both services share:
 * the internal token itself never verifies a user token. Accepted until the
 * admin issues the signed form only (ADR-0126, steps 3 and 4).
 */
export function deriveAccessTokenKey(internalToken: string): Uint8Array {
  return new Uint8Array(
    hkdfSync("sha256", internalToken, KEY_SALT, KEY_INFO, 32),
  );
}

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

/** The algorithm the token says it is signed with, or null for garbage. */
const algorithmOf = (token: string): unknown => {
  try {
    return decodeProtectedHeader(token).alg;
  } catch {
    return null;
  }
};

@Injectable()
export class AccessTokenVerifier implements OnModuleInit {
  private readonly logger = new Logger(AccessTokenVerifier.name);
  // undefined: not read yet; null: refused, until the service restarts
  private publicKey: KeyObject | null | undefined;

  /** The public key is read at start-up, so that the log says it at once. */
  public onModuleInit(): void {
    this.signedFormKey();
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
   * refused, as a missing, expired, forged or foreign one. Each form is
   * checked with its own key and its own algorithm only: the header chooses
   * the form, never the key.
   */
  public async verifyAccess(
    token: string | null | undefined,
  ): Promise<VerifiedAccess | null> {
    if (!token) return null;
    const algorithm = algorithmOf(token);
    let payload: JWTPayload | null = null;
    if (algorithm === "RS256") payload = await this.verifySigned(token);
    else if (algorithm === "HS256") payload = await this.verifyDerived(token);
    return typeof payload?.sub === "string" &&
      payload.sub !== "" &&
      typeof payload.exp === "number"
      ? { userId: payload.sub, expiresAt: new Date(payload.exp * 1000) }
      : null;
  }

  /** The HS256 form, with the key derived from the internal token. */
  private async verifyDerived(token: string): Promise<JWTPayload | null> {
    const internalToken = process.env.NOTIFICATION_INTERNAL_TOKEN;
    if (!internalToken) {
      this.logger.error(
        "NOTIFICATION_INTERNAL_TOKEN is not set: access tokens cannot be verified",
      );
      return null;
    }
    try {
      const { payload } = await jwtVerify(
        token,
        deriveAccessTokenKey(internalToken),
        {
          issuer: ACCESS_TOKEN_ISSUER,
          audience: ACCESS_TOKEN_AUDIENCE,
          algorithms: ["HS256"],
          requiredClaims: ["exp"],
        },
      );
      return payload;
    } catch {
      return null;
    }
  }

  /**
   * The RS256 form (ADR-0126), with the admin public key alone. A session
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
   * error code or name, never its content or its path: the signed form is
   * then refused, and the HS256 form keeps working.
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
      this.logger.warn(
        `Signed access tokens are refused: the admin public key cannot be used (${keyProblem(error)}); the HS256 form is still accepted`,
      );
    }
    return this.publicKey;
  }
}
