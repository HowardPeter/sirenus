// Narrow port over the IoT Data Plane Publish call, see design.md "Module layout".
// Same style as ExecutionStarter in open.ts: the publisher depends on the interface, tests inject a fake.
import { IoTDataPlaneClient, PublishCommand } from "@aws-sdk/client-iot-data-plane";

/** Longest a single publish may take, whatever time is left. */
export const PUBLISH_TIMEOUT_MS = 1000;

export interface PublishParams {
  readonly topic: string;
  readonly payload: string;
}

export interface IotPort {
  /**
   * Publishes at QoS 1, retained. The request is aborted after the smaller of `PUBLISH_TIMEOUT_MS` and
   * `timeLeftMs`. Throws when the publish fails, is aborted, or no time is left.
   */
  publish(params: PublishParams, timeLeftMs: number): Promise<void>;
}

export interface IotPortOptions {
  /** Host name of the account's IoT data endpoint. Read by the caller at call time (design.md "Configuration"). */
  readonly endpoint: string;
  /** Injected in tests; the real client is built on first use. */
  readonly client?: Pick<IoTDataPlaneClient, "send">;
}

/** Builds nothing at import or creation time, so no AWS configuration is needed until the first publish. */
export function createIotPort(options: IotPortOptions): IotPort {
  let client = options.client;
  return {
    async publish({ topic, payload }, timeLeftMs) {
      if (!(timeLeftMs > 0)) throw new Error("no time left for the publish");
      client ??= new IoTDataPlaneClient({ endpoint: `https://${options.endpoint}`, maxAttempts: 1 });
      const active = client;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), Math.min(PUBLISH_TIMEOUT_MS, timeLeftMs));
      try {
        await active.send(new PublishCommand({ topic, payload: Buffer.from(payload, "utf8"), qos: 1, retain: true }), {
          abortSignal: controller.signal,
        });
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
