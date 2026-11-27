import { CognitoJwtVerifier } from "aws-jwt-verify";
import { createWsAuthorizerHandler } from "./handler";

function createVerifier() {
  const userPoolId = process.env.USER_POOL_ID;
  const clientId = process.env.USER_POOL_CLIENT_ID;
  if (!userPoolId || !clientId) throw new Error("USER_POOL_ID and USER_POOL_CLIENT_ID are required");
  // Checks signature, issuer, token_use and client id.
  return CognitoJwtVerifier.create({ userPoolId, tokenUse: "access", clientId });
}

/** Built on first use so importing this module needs no configuration. */
let verifier: ReturnType<typeof createVerifier> | undefined;

export const handler = createWsAuthorizerHandler({
  verify: (token) => {
    verifier ??= createVerifier();
    return verifier.verify(token);
  },
});
