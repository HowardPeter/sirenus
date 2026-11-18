import fc from "fast-check";
import { describe, expect, it } from "vitest";

import {
  FLOW_ID_SUFFIX,
  INSTANCE_ID_SUFFIX,
  PARAMETER_NOT_FOUND,
  readCallConfig,
  SOURCE_NUMBER_SUFFIX,
  VOICE_SUFFIX,
} from "../../notify-call/config";
import { createFakeClock } from "../support/fake-clock";
import { createFakeConnect } from "../support/fake-connect";
import { createFakeSsm } from "../support/fake-ssm";

// Feature: voice-operator, Property 7: Invalid names or empty values never reach Connect and give ParameterNotFound
// Validates: Requirements 2.1, 3.3

const NUM_RUNS = 100;
const PREFIX = "/sirenus/dev";
const PHONE_NAME = "/sirenus/dev/oncall/primary-phone";
const VALID_VOICE = JSON.stringify({ voiceId: "Joanna", engine: "neural" });

/** Every name the batch read asks for, with a well-formed stored value. */
const STORED: Record<string, string> = {
  [PHONE_NAME]: "placeholder-destination",
  [`${PREFIX}${INSTANCE_ID_SUFFIX}`]: "placeholder-instance",
  [`${PREFIX}${FLOW_ID_SUFFIX}`]: "placeholder-flow",
  [`${PREFIX}${SOURCE_NUMBER_SUFFIX}`]: "placeholder-source",
  [`${PREFIX}${VOICE_SUFFIX}`]: VALID_VOICE,
};
const NAMES = Object.keys(STORED);

const nonEmptySubset = fc.subarray(NAMES, { minLength: 1 });

/** The step's rule: Connect is asked only when the read succeeded. */
async function readThenMaybeCall(
  ssm: ReturnType<typeof createFakeSsm>,
  connect: ReturnType<typeof createFakeConnect>,
) {
  const result = await readCallConfig(
    { ssm, clock: createFakeClock() },
    { prefix: PREFIX, phoneParameterName: PHONE_NAME },
  );
  if (result.ok) {
    await connect.startOutboundVoiceContact({
      DestinationPhoneNumber: result.config.destinationNumber,
      SourcePhoneNumber: result.config.sourceNumber,
      InstanceId: result.config.instanceId,
      ContactFlowId: result.config.flowId,
    });
  }
  return result;
}

describe("Property 7: missing parameters", () => {
  it("baseline: with every value stored the read succeeds and Connect is asked once", async () => {
    const ssm = createFakeSsm({ values: STORED });
    const connect = createFakeConnect();
    const result = await readThenMaybeCall(ssm, connect);
    expect(result.ok).toBe(true);
    expect(connect.requests).toHaveLength(1);
  });

  it("any non-empty list of invalid names gives ParameterNotFound and no Connect request", async () => {
    await fc.assert(
      fc.asyncProperty(nonEmptySubset, async (invalid) => {
        const ssm = createFakeSsm({ values: STORED, invalidNames: invalid });
        const connect = createFakeConnect();
        const result = await readThenMaybeCall(ssm, connect);
        expect(result).toEqual({ ok: false, errorCode: PARAMETER_NOT_FOUND });
        expect(connect.requests).toHaveLength(0);
        expect(ssm.calls).toHaveLength(1);
        expect(ssm.calls[0]?.WithDecryption).toBe(true);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it("any non-empty set of empty values gives ParameterNotFound and no Connect request", async () => {
    await fc.assert(
      fc.asyncProperty(nonEmptySubset, async (emptied) => {
        const values = { ...STORED };
        for (const name of emptied) values[name] = "";
        const ssm = createFakeSsm({ values });
        const connect = createFakeConnect();
        const result = await readThenMaybeCall(ssm, connect);
        expect(result).toEqual({ ok: false, errorCode: PARAMETER_NOT_FOUND });
        expect(connect.requests).toHaveLength(0);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it("any mix of invalid names and empty values gives ParameterNotFound and no Connect request", async () => {
    await fc.assert(
      fc.asyncProperty(nonEmptySubset, nonEmptySubset, async (invalid, emptied) => {
        const values = { ...STORED };
        for (const name of emptied) values[name] = "";
        const ssm = createFakeSsm({ values, invalidNames: invalid });
        const connect = createFakeConnect();
        const result = await readThenMaybeCall(ssm, connect);
        expect(result).toEqual({ ok: false, errorCode: PARAMETER_NOT_FOUND });
        expect(connect.requests).toHaveLength(0);
      }),
      { numRuns: NUM_RUNS },
    );
  });
});
