import { generateKeyPairSync, sign } from "node:crypto";
import type { APIGatewayRequestAuthorizerEvent } from "aws-lambda";
import { CognitoJwtVerifier } from "aws-jwt-verify";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createWsAuthorizerHandler } from "../../ws-authorizer/handler";

// Real verifier with a locally cached key, so signature, issuer, token_use, client and expiry
// are checked by the same library the deployed handler uses.
const POOL_ID = "us-east-1_TestPool1";
const CLIENT_ID = "test-client-id";
const ISSUER = `https://cognito-idp.us-east-1.amazonaws.com/${POOL_ID}`;
const KID = "test-kid";
const METHOD_ARN = "arn:aws:execute-api:us-east-1:000000000000:api/dev/$connect";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });

function b64url(input: Buffer | string): string {
  return Buffer.from(input).toString("base64url");
}

function makeToken(overrides: Record<string, unknown> = {}): string {
  const now = Math.floor(Date.now() / 1000);
  const payload = {
    sub: "user-1",
    iss: ISSUER,
    client_id: CLIENT_ID,
    token_use: "access",
    scope: "aws.cognito.signin.user.admin",
    iat: now,
    exp: now + 3600,
    ...overrides,
  };
  const head = b64url(JSON.stringify({ alg: "RS256", kid: KID, typ: "JWT" }));
  const body = b64url(JSON.stringify(payload));
  const signature = sign("RSA-SHA256", Buffer.from(`${head}.${body}`), privateKey);
  return `${head}.${body}.${b64url(signature)}`;
}

function eventWith(token?: string): APIGatewayRequestAuthorizerEvent {
  return {
    type: "REQUEST",
    methodArn: METHOD_ARN,
    queryStringParameters: token === undefined ? null : { token },
  } as unknown as APIGatewayRequestAuthorizerEvent;
}

const effectOf = (r: { policyDocument: { Statement: unknown[] } }) =>
  (r.policyDocument.Statement[0] as { Effect: string }).Effect;

let handler: ReturnType<typeof createWsAuthorizerHandler>;

beforeAll(() => {
  const verifier = CognitoJwtVerifier.create({ userPoolId: POOL_ID, tokenUse: "access", clientId: CLIENT_ID });
  const jwk = { ...publicKey.export({ format: "jwk" }), kid: KID, alg: "RS256", use: "sig" };
  verifier.cacheJwks({ keys: [jwk] } as Parameters<typeof verifier.cacheJwks>[0]);
  handler = createWsAuthorizerHandler({ verify: (t) => verifier.verify(t) });
});

afterEach(() => vi.restoreAllMocks());

describe("ws-authorizer", () => {
  it("allows a valid access token", async () => {
    const result = await handler(eventWith(makeToken()));
    expect(effectOf(result)).toBe("Allow");
    expect(result.principalId).toBe("user-1");
  });

  it("denies a missing token", async () => {
    expect(effectOf(await handler(eventWith()))).toBe("Deny");
  });

  it("denies an expired token", async () => {
    const past = Math.floor(Date.now() / 1000) - 7200;
    const result = await handler(eventWith(makeToken({ iat: past - 3600, exp: past })));
    expect(effectOf(result)).toBe("Deny");
  });

  it("denies a wrong issuer", async () => {
    const iss = "https://cognito-idp.us-east-1.amazonaws.com/us-east-1_Other";
    expect(effectOf(await handler(eventWith(makeToken({ iss }))))).toBe("Deny");
  });

  it("denies a wrong client", async () => {
    expect(effectOf(await handler(eventWith(makeToken({ client_id: "other-client" }))))).toBe("Deny");
  });

  it("denies an id token", async () => {
    const idToken = makeToken({ token_use: "id", aud: CLIENT_ID, client_id: undefined });
    expect(effectOf(await handler(eventWith(idToken)))).toBe("Deny");
  });

  it("logs a reason code and never the token", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const token = makeToken({ client_id: "other-client" });
    await handler(eventWith(token));
    const logged = warn.mock.calls.flat().join(" ");
    expect(logged).toContain("ws_denied");
    expect(logged).not.toContain(token);
  });
});
