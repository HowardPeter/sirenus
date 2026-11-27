// Fake API Gateway management API for ws-push (control-room-ui 9.3 to 9.5). Each connection answers
// ok, 410 Gone or another error. Sends are recorded per connection in call order, so a test can check
// that every ok connection got every event unchanged and in order.

/** The three outcomes a connection can have. */
export type ConnectionOutcome = "ok" | "gone" | "error";

export interface PostToConnectionInput {
  readonly ConnectionId: string;
  readonly Data: string;
}

export interface SentMessage {
  readonly connectionId: string;
  readonly data: string;
  /** 1-based call number across all connections. */
  readonly index: number;
  /** False when the call was rejected (410 or other error). */
  readonly delivered: boolean;
}

/** Error shaped like the SDK's: a `name` and `$metadata.httpStatusCode`. */
export interface HttpStatusError extends Error {
  readonly $metadata: { readonly httpStatusCode: number };
}

export function goneError(): HttpStatusError {
  return Object.assign(new Error("Gone"), { name: "GoneException", $metadata: { httpStatusCode: 410 } });
}

export function otherSendError(status = 500): HttpStatusError {
  return Object.assign(new Error("send failed"), {
    name: status === 429 ? "LimitExceededException" : "InternalFailureException",
    $metadata: { httpStatusCode: status },
  });
}

export interface FakeWsManagement {
  postToConnection(input: PostToConnectionInput): Promise<void>;
  /** Sets the outcome of one connection from now on. Unset connections use the default. */
  setOutcome(connectionId: string, outcome: ConnectionOutcome): void;
  /** Outcome of connections without their own; starts as "ok". */
  setDefaultOutcome(outcome: ConnectionOutcome): void;
  /** The next calls to this connection reject with these errors, one per call, then its outcome applies. */
  failNext(connectionId: string, ...errors: Error[]): void;
  /** Every call in order, delivered or not. */
  readonly sent: readonly SentMessage[];
  /** Data delivered to one connection, in order. */
  deliveredTo(connectionId: string): string[];
  /** Connection ids that answered 410, in the order first seen, without repeats. */
  readonly goneIds: readonly string[];
}

export interface FakeWsManagementOptions {
  /** Outcome per connection id; others are "ok". */
  readonly outcomes?: Readonly<Record<string, ConnectionOutcome>>;
}

export function createFakeWsManagement(options: FakeWsManagementOptions = {}): FakeWsManagement {
  const outcomes = new Map(Object.entries(options.outcomes ?? {}));
  const queued = new Map<string, Error[]>();
  const sent: SentMessage[] = [];
  const goneIds: string[] = [];
  let fallback: ConnectionOutcome = "ok";

  return {
    async postToConnection({ ConnectionId, Data }) {
      const index = sent.length + 1;
      const record = (delivered: boolean): void => {
        sent.push({ connectionId: ConnectionId, data: Data, index, delivered });
      };
      const fault = queued.get(ConnectionId)?.shift();
      if (fault !== undefined) {
        record(false);
        throw fault;
      }
      const outcome = outcomes.get(ConnectionId) ?? fallback;
      if (outcome === "gone") {
        record(false);
        if (!goneIds.includes(ConnectionId)) goneIds.push(ConnectionId);
        throw goneError();
      }
      if (outcome === "error") {
        record(false);
        throw otherSendError();
      }
      record(true);
    },
    setOutcome: (connectionId, outcome) => void outcomes.set(connectionId, outcome),
    setDefaultOutcome: (outcome) => void (fallback = outcome),
    failNext(connectionId, ...errors) {
      queued.set(connectionId, [...(queued.get(connectionId) ?? []), ...errors]);
    },
    sent,
    deliveredTo: (connectionId) => sent.filter((m) => m.connectionId === connectionId && m.delivered).map((m) => m.data),
    goneIds,
  };
}
