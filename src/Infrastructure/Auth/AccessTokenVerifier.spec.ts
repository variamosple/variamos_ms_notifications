import { generateKeyPairSync, hkdfSync, type KeyObject } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Logger } from "@nestjs/common";
import { CompactSign, type JWTHeaderParameters, SignJWT } from "jose";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ACCESS_TOKEN_AUDIENCE,
  ACCESS_TOKEN_ISSUER,
  ACCESS_TOKEN_USE,
  ACCESS_TOKEN_USE_HEADER,
  AccessTokenVerifier,
  bearerToken,
  PUBLIC_KEY_PATH_VARIABLE,
} from "./AccessTokenVerifier.js";

const INTERNAL_TOKEN = "shared-internal-token";

// The key of the former HS256 form, derived from the internal token
// (ADR-0001, removed by ADR-0126): this service no longer knows it
const derivedKey = (internalToken: string) =>
  new Uint8Array(
    hkdfSync(
      "sha256",
      internalToken,
      "variamos-notifications",
      "user-access-token:v1",
      32,
    ),
  );

describe("bearerToken", () => {
  it.each([
    ["Bearer abc.def.ghi", "abc.def.ghi"],
    ["bearer   abc", "abc"],
    ["  Bearer abc  ", "abc"],
    ["Token Bearer abc", null],
    ["Bearer abc def", null],
    ["Basic abc", null],
    ["Bearer", null],
    [undefined, null],
    [["Bearer abc"], null],
  ])("reads %j as %j", (header, expected) => {
    expect(bearerToken(header)).toBe(expected);
  });
});

// RS256 with the session key of the admin, verified here with its public
// key alone (ADR-0126)
describe("AccessTokenVerifier", () => {
  const sessionKeys = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const otherKeys = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const pem = (key: KeyObject, type: "spki" | "pkcs8") =>
    key.export({ type, format: "pem" }).toString();
  const now = () => Math.floor(Date.now() / 1000);
  let folder: string;

  // A key file, as variamos_server mounts it, named by the variable
  const useKeyFile = (content: string) => {
    const file = path.join(folder, "jwtRS256.key.pub");
    writeFileSync(file, content);
    vi.stubEnv(PUBLIC_KEY_PATH_VARIABLE, file);
  };

  // Same header and claims as variamos_ms_admin (NotificationAccessTokenIssuer);
  // an undefined value removes the field
  const signSigned = ({
    header = {},
    claims = {},
    key = sessionKeys.privateKey,
    crit = { [ACCESS_TOKEN_USE_HEADER]: true },
  }: {
    header?: Record<string, unknown>;
    claims?: Record<string, unknown>;
    key?: KeyObject;
    crit?: Record<string, boolean>;
  } = {}) => {
    const withoutUndefined = (fields: Record<string, unknown>) =>
      Object.fromEntries(
        Object.entries(fields).filter(([, value]) => value !== undefined),
      );
    return new SignJWT(
      withoutUndefined({
        sub: "user-42",
        iss: ACCESS_TOKEN_ISSUER,
        aud: ACCESS_TOKEN_AUDIENCE,
        iat: now(),
        exp: 2_000_000_000,
        ...claims,
      }),
    )
      .setProtectedHeader(
        withoutUndefined({
          alg: "RS256",
          typ: "JWT",
          kid: "private-signing-key",
          crit: [ACCESS_TOKEN_USE_HEADER],
          [ACCESS_TOKEN_USE_HEADER]: ACCESS_TOKEN_USE,
          ...header,
        }) as JWTHeaderParameters,
      )
      .sign(key, { crit });
  };

  // The former HS256 form of variamos_ms_admin (ADR-0001), valid otherwise
  const formerForm = (key: Uint8Array) =>
    new SignJWT({})
      .setProtectedHeader({ alg: "HS256", typ: "JWT" })
      .setSubject("user-42")
      .setIssuer(ACCESS_TOKEN_ISSUER)
      .setAudience(ACCESS_TOKEN_AUDIENCE)
      .setIssuedAt()
      .setExpirationTime("15m")
      .sign(key);

  // A session token of variamos-security (CreateJWT): the same key, a
  // header of alg and kid only, the claims of a session
  const sessionToken = (audience: string) =>
    new CompactSign(
      Buffer.from(
        JSON.stringify({
          sub: "user-42",
          name: "Ada",
          userName: "ada",
          email: "ada@example.org",
          roles: ["Administrator"],
          permissions: [],
          iat: now(),
          exp: 2_000_000_000,
          iss: ACCESS_TOKEN_ISSUER,
          aud: audience,
          auth_time: now(),
        }),
      ),
    )
      .setProtectedHeader({ alg: "RS256", kid: "private-signing-key" })
      .sign(sessionKeys.privateKey);

  beforeEach(() => {
    // Each new verifier says how it reads the key: silent here, checked below
    vi.spyOn(Logger.prototype, "log").mockImplementation(() => {});
    folder = mkdtempSync(path.join(tmpdir(), "access-token-"));
    vi.stubEnv("NOTIFICATION_INTERNAL_TOKEN", INTERNAL_TOKEN);
    useKeyFile(pem(sessionKeys.publicKey, "spki"));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(folder, { recursive: true, force: true });
  });

  it("returns the user of a token signed by the admin", async () => {
    await expect(
      new AccessTokenVerifier().verify(await signSigned()),
    ).resolves.toEqual({ userId: "user-42" });
  });

  it("accepts a token within clock tolerance after expiry or slight future issue time", async () => {
    const verifier = new AccessTokenVerifier();

    await expect(
      verifier.verify(await signSigned({ claims: { exp: now() - 15 } })),
    ).resolves.toEqual({ userId: "user-42" });
    await expect(
      verifier.verify(await signSigned({ claims: { iat: now() + 15 } })),
    ).resolves.toEqual({ userId: "user-42" });
    await expect(
      verifier.verify(await signSigned({ claims: { iat: now() - 15 * 60 } })),
    ).resolves.toEqual({ userId: "user-42" });
  });

  it("gives the moment the token expires (ADM-N19)", async () => {
    await expect(
      new AccessTokenVerifier().verifyAccess(await signSigned()),
    ).resolves.toEqual({
      userId: "user-42",
      expiresAt: new Date(2_000_000_000 * 1000),
    });
  });

  // NOT-01: the former form let anyone with a token test values of the
  // internal token offline; with the step 4 of ADR-0126, it opens nothing
  it("refuses the former HS256 form, even signed with the key derived from the configured internal token", async () => {
    const verifier = new AccessTokenVerifier();

    await expect(
      verifier.verifyAccess(await formerForm(derivedKey(INTERNAL_TOKEN))),
    ).resolves.toBeNull();
    await expect(
      verifier.verify(await formerForm(derivedKey(INTERNAL_TOKEN))),
    ).resolves.toBeNull();
  });

  it("verifies without the internal token: it is not a key of the access tokens", async () => {
    vi.stubEnv("NOTIFICATION_INTERNAL_TOKEN", "");

    await expect(
      new AccessTokenVerifier().verify(await signSigned()),
    ).resolves.toEqual({ userId: "user-42" });
  });

  it.each([
    ["a session token", () => sessionToken("variamos-platform")],
    [
      "a session token with the audience of this service",
      () => sessionToken(ACCESS_TOKEN_AUDIENCE),
    ],
    [
      "a token without the critical header",
      () =>
        signSigned({
          header: { crit: undefined, [ACCESS_TOKEN_USE_HEADER]: undefined },
          crit: {},
        }),
    ],
    [
      "a token whose use is not critical",
      () => signSigned({ header: { crit: undefined }, crit: {} }),
    ],
    [
      "a token for another use",
      () => signSigned({ header: { [ACCESS_TOKEN_USE_HEADER]: "sessions" } }),
    ],
    [
      "a token with another critical header",
      () =>
        signSigned({
          header: {
            crit: [ACCESS_TOKEN_USE_HEADER, "other_use"],
            other_use: "x",
          },
          crit: { [ACCESS_TOKEN_USE_HEADER]: true, other_use: true },
        }),
    ],
    [
      "another audience",
      () => signSigned({ claims: { aud: "variamos-platform" } }),
    ],
    ["another issuer", () => signSigned({ claims: { iss: "someone-else" } })],
    ["no subject", () => signSigned({ claims: { sub: undefined } })],
    ["an empty subject", () => signSigned({ claims: { sub: "" } })],
    ["no time of issue", () => signSigned({ claims: { iat: undefined } })],
    ["no expiry", () => signSigned({ claims: { exp: undefined } })],
    ["an expired token", () => signSigned({ claims: { exp: now() - 60 } })],
    [
      "a token expired beyond clock tolerance",
      () => signSigned({ claims: { exp: now() - 35 } }),
    ],
    [
      "a token older than the maximum token age even with a future expiry",
      () =>
        signSigned({
          claims: { iat: now() - 16 * 60 - 31, exp: 2_000_000_000 },
        }),
    ],
    [
      "a token issued beyond future clock tolerance",
      () => signSigned({ claims: { iat: now() + 60 } }),
    ],
    [
      "the former HS256 form, signed with the key derived from the internal token",
      () => formerForm(derivedKey(INTERNAL_TOKEN)),
    ],
    [
      "an HS256 token signed with the internal token itself",
      () => formerForm(new TextEncoder().encode(INTERNAL_TOKEN)),
    ],
    ["another private key", () => signSigned({ key: otherKeys.privateKey })],
    [
      "an HMAC made with the public key",
      () =>
        new SignJWT({ sub: "user-42", exp: 2_000_000_000 })
          .setProtectedHeader({ alg: "HS256" })
          .setIssuer(ACCESS_TOKEN_ISSUER)
          .setAudience(ACCESS_TOKEN_AUDIENCE)
          .sign(new TextEncoder().encode(pem(sessionKeys.publicKey, "spki"))),
    ],
    [
      "an unsigned token",
      async () =>
        `${Buffer.from('{"alg":"none"}').toString("base64url")}.${Buffer.from(
          JSON.stringify({
            sub: "user-42",
            iss: ACCESS_TOKEN_ISSUER,
            aud: ACCESS_TOKEN_AUDIENCE,
            exp: 2_000_000_000,
          }),
        ).toString("base64url")}.`,
    ],
  ])("refuses %s", async (_label, makeToken) => {
    await expect(
      new AccessTokenVerifier().verify(await makeToken()),
    ).resolves.toBeNull();
  });

  it.each([
    ["no token", null],
    ["an empty token", ""],
    ["garbage", "not-a-jwt"],
  ])("returns null for %s", async (_label, token) => {
    await expect(new AccessTokenVerifier().verify(token)).resolves.toBeNull();
  });

  it("says at start-up that it verifies signed tokens, without the path", () => {
    const log = vi.mocked(Logger.prototype.log);

    new AccessTokenVerifier().onModuleInit();

    expect(log).toHaveBeenCalledExactlyOnceWith(
      "Signed access tokens are verified with the admin public key",
    );
  });

  describe("without a usable public key", () => {
    const ecKeys = generateKeyPairSync("ec", { namedCurve: "P-256" });

    it.each([
      [
        "the variable is not set",
        () => vi.stubEnv(PUBLIC_KEY_PATH_VARIABLE, undefined),
        "VARIAMOS_PUBLIC_KEY_PATH is not set",
      ],
      [
        "the variable is blank",
        () => vi.stubEnv(PUBLIC_KEY_PATH_VARIABLE, " "),
        "VARIAMOS_PUBLIC_KEY_PATH is not set",
      ],
      [
        "the file is missing",
        () =>
          vi.stubEnv(PUBLIC_KEY_PATH_VARIABLE, path.join(folder, "missing")),
        "ENOENT",
      ],
      [
        "the file holds no key",
        () => useKeyFile("not a key"),
        "ERR_OSSL_UNSUPPORTED",
      ],
      [
        "the file holds the private key",
        () => useKeyFile(pem(sessionKeys.privateKey, "pkcs8")),
        "a private key, not a public one",
      ],
      [
        "the key is not RSA",
        () => useKeyFile(pem(ecKeys.publicKey, "spki")),
        "not an RSA key",
      ],
    ])(
      "refuses every token when %s, the former form too, and says it once",
      async (_label, breakKey, reason) => {
        breakKey();
        const error = vi
          .spyOn(Logger.prototype, "error")
          .mockImplementation(() => {});
        const verifier = new AccessTokenVerifier();

        verifier.onModuleInit();
        await expect(verifier.verify(await signSigned())).resolves.toBeNull();
        await expect(verifier.verify(await signSigned())).resolves.toBeNull();
        await expect(
          verifier.verify(await formerForm(derivedKey(INTERNAL_TOKEN))),
        ).resolves.toBeNull();

        expect(error).toHaveBeenCalledExactlyOnceWith(
          `Access tokens are refused: the admin public key cannot be used (${reason})`,
        );
      },
    );

    it.each([
      [
        "the variable is not set",
        () => vi.stubEnv(PUBLIC_KEY_PATH_VARIABLE, undefined),
      ],
      [
        "the file is missing",
        () =>
          vi.stubEnv(PUBLIC_KEY_PATH_VARIABLE, path.join(folder, "missing")),
      ],
      [
        "the file holds the private key",
        () => useKeyFile(pem(sessionKeys.privateKey, "pkcs8")),
      ],
      ["the key is not RSA", () => useKeyFile(pem(ecKeys.publicKey, "spki"))],
    ])("refuses to start in production when %s", (_label, breakKey) => {
      vi.stubEnv("NODE_ENV", "production");
      breakKey();
      const error = vi
        .spyOn(Logger.prototype, "error")
        .mockImplementation(() => {});

      expect(() => new AccessTokenVerifier().onModuleInit()).toThrow(
        "Cannot start in production without a usable admin public key",
      );
      expect(error).toHaveBeenCalledOnce();
    });

    it("starts in production when the public key is valid", () => {
      vi.stubEnv("NODE_ENV", "production");

      expect(() => new AccessTokenVerifier().onModuleInit()).not.toThrow();
    });
  });

  it("reads the key once: a key changed later counts after a restart", async () => {
    const verifier = new AccessTokenVerifier();
    await expect(verifier.verify(await signSigned())).resolves.toEqual({
      userId: "user-42",
    });

    useKeyFile(pem(otherKeys.publicKey, "spki"));

    await expect(verifier.verify(await signSigned())).resolves.toEqual({
      userId: "user-42",
    });
    await expect(
      new AccessTokenVerifier().verify(await signSigned()),
    ).resolves.toBeNull();
  });

  it("reads a relative path from the working directory", async () => {
    const cwd = vi.spyOn(process, "cwd").mockReturnValue(folder);
    vi.stubEnv(PUBLIC_KEY_PATH_VARIABLE, "jwtRS256.key.pub");

    await expect(
      new AccessTokenVerifier().verify(await signSigned()),
    ).resolves.toEqual({ userId: "user-42" });
    cwd.mockRestore();
  });
});
