// Fake Amazon Connect `StartOutboundVoiceContact` with client-token semantics (voice-operator 2.2).
// The same token returns the same contact and never rings twice, even when the first answer was lost.
// A repeated token with different parameters raises IdempotencyException, like the real service.
import type { FakeClock } from "./fake-clock";

export interface FakeConnectInput {
  readonly ClientToken?: string;
  readonly DestinationPhoneNumber?: string;
  readonly SourcePhoneNumber?: string;
  readonly InstanceId?: string;
  readonly ContactFlowId?: string;
  readonly Attributes?: Readonly<Record<string, string>>;
  readonly [key: string]: unknown;
}

export interface FakeConnectOutput {
  readonly ContactId: string;
}

export type ConnectFault =
  /** Rejects before the request is accepted: no contact is created. */
  | { readonly kind: "reject"; readonly error: Error }
  /** Creates the contact, then rejects: the answer is lost on the way back. */
  | { readonly kind: "lose-answer"; readonly error: Error };

export interface FakeConnectOptions {
  readonly clock?: FakeClock;
  readonly latencyMs?: number;
}

export interface FakeConnect {
  startOutboundVoiceContact(input: FakeConnectInput): Promise<FakeConnectOutput>;
  /** The next calls consume these faults, one per call, then answer normally. */
  failNext(...faults: ConnectFault[]): void;
  /** Every request received, accepted or not, in order. */
  readonly requests: readonly FakeConnectInput[];
  /** Distinct contacts created, in order: each one is one ring. */
  readonly contacts: readonly { contactId: string; input: FakeConnectInput }[];
}

function connectError(name: string): Error {
  const err = new Error(name);
  err.name = name;
  return err;
}

export const connectFault = {
  reject: (error: Error): ConnectFault => ({ kind: "reject", error }),
  loseAnswer: (error: Error): ConnectFault => ({ kind: "lose-answer", error }),
};

function sameParams(a: FakeConnectInput, b: FakeConnectInput): boolean {
  return JSON.stringify(a, Object.keys(a).sort()) === JSON.stringify(b, Object.keys(b).sort()) &&
    JSON.stringify(a.Attributes ?? {}, Object.keys(a.Attributes ?? {}).sort()) ===
      JSON.stringify(b.Attributes ?? {}, Object.keys(b.Attributes ?? {}).sort());
}

export function createFakeConnect(options: FakeConnectOptions = {}): FakeConnect {
  const requests: FakeConnectInput[] = [];
  const contacts: { contactId: string; input: FakeConnectInput }[] = [];
  const byToken = new Map<string, { contactId: string; input: FakeConnectInput }>();
  const faults: ConnectFault[] = [];

  return {
    async startOutboundVoiceContact(input) {
      requests.push(input);
      if (options.clock && options.latencyMs) options.clock.advance(options.latencyMs);
      const fault = faults.shift();
      if (fault?.kind === "reject") throw fault.error;

      const token = input.ClientToken;
      let entry = token === undefined ? undefined : byToken.get(token);
      if (entry && !sameParams(entry.input, input)) throw connectError("IdempotencyException");
      if (!entry) {
        entry = { contactId: `contact-${contacts.length + 1}`, input };
        contacts.push(entry);
        if (token !== undefined) byToken.set(token, entry);
      }
      if (fault?.kind === "lose-answer") throw fault.error;
      return { ContactId: entry.contactId };
    },
    failNext: (...f) => void faults.push(...f),
    requests,
    contacts,
  };
}
