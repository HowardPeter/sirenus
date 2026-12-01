// Real AWS adapters for the seams in faults.ts: FIS client and the SSM fault switch writer.
import {
  FisClient,
  GetExperimentCommand,
  ListExperimentsCommand,
  StartExperimentCommand,
  StopExperimentCommand,
} from "@aws-sdk/client-fis";
import { PutParameterCommand, SSMClient } from "@aws-sdk/client-ssm";
import type { FaultFlag } from "../lib/fault-flag.js";
import type { FisApi, FisExperiment, FisState, FlagWriter } from "./faults.js";

interface FisExperimentLike {
  id?: string;
  state?: { status?: string };
  tags?: Record<string, string>;
}

function toExperiment(e: FisExperimentLike | undefined): FisExperiment {
  if (!e?.id || !e.state?.status) throw new Error("FIS returned an experiment without id or state");
  return { id: e.id, state: e.state.status as FisState, tags: e.tags ?? {} };
}

type Send = (command: unknown) => Promise<any>;

/** StopExperiment on an experiment that already ended: `ValidationException ... in final state`. */
export function isAlreadyFinal(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const e = err as { name?: unknown; message?: unknown };
  return e.name === "ValidationException" && typeof e.message === "string" && /final state/i.test(e.message);
}

export function createFisApi(client: { send: Send } = new FisClient({}) as unknown as { send: Send }): FisApi {
  const send: Send = (c) => client.send(c);
  return {
    async startExperiment({ templateId, clientToken, tags }) {
      const out = await send(new StartExperimentCommand({ experimentTemplateId: templateId, clientToken, tags }));
      return toExperiment(out.experiment);
    },
    async stopExperiment(id) {
      try {
        await send(new StopExperimentCommand({ id }));
      } catch (err) {
        // FIS may stop it between our read and our stop (e.g. its own stop condition, the safety
        // alarm): the fault is already gone, which is what we wanted. Not a worker error.
        if (isAlreadyFinal(err)) return;
        throw err;
      }
    },
    async getExperiment(id) {
      const out = await send(new GetExperimentCommand({ id }));
      return toExperiment(out.experiment);
    },
    async listExperiments(templateId) {
      const all: FisExperiment[] = [];
      let nextToken: string | undefined;
      do {
        const out = await send(new ListExperimentsCommand({ experimentTemplateId: templateId, nextToken }));
        for (const e of out.experiments ?? []) all.push(toExperiment(e));
        nextToken = out.nextToken;
      } while (nextToken);
      return all;
    },
  };
}

/** Writes the fault switch parameter named by `FAULT_FLAG_PARAM`. */
export function createFlagWriter(
  paramName: string | undefined = process.env.FAULT_FLAG_PARAM,
  client: { send: Send } = new SSMClient({}) as unknown as { send: Send },
): FlagWriter {
  return {
    async write(flag: FaultFlag) {
      if (!paramName) throw new Error("FAULT_FLAG_PARAM is required");
      await client.send(
        new PutParameterCommand({ Name: paramName, Value: JSON.stringify(flag), Type: "String", Overwrite: true }),
      );
    },
  };
}
