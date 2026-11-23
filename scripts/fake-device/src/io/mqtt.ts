// MQTT connection: mutual TLS, QoS 1 subscribe after every connect, own fixed-delay reconnect loop,
// Ready on the subscription grant, messages queued until Ready. Requirements 4.1 to 4.7, 7.2.
// The module has no publish path: the client interface below does not even expose one (4.7).
// Error values are handed to the caller as-is; the caller turns them into secret-safe lines
// (core/errors.ts), so no third-party message text is read here.
import mqtt from "mqtt";

/** Fixed reconnect delay, no jitter (design Decisions). */
export const RECONNECT_DELAY_MS = 5000;
/** Port for MQTT over mutual TLS on IoT Core. */
export const MQTT_PORT = 8883;
/** Upper bound on closing the connection, so a dead link cannot keep the process alive. */
export const CLOSE_BOUND_MS = 2000;

/** The subset of the MQTT client this module uses. No publish. Tests pass a fake. */
export interface MqttClientLike {
  on(event: "connect", fn: () => void): unknown;
  on(event: "close", fn: () => void): unknown;
  on(event: "error", fn: (err: unknown) => void): unknown;
  on(event: "message", fn: (topic: string, payload: Uint8Array, packet: { retain?: boolean }) => void): unknown;
  subscribe(
    topic: string,
    opts: { qos: 1 },
    cb: (err: unknown, granted?: ReadonlyArray<{ qos: number }> | null) => void,
  ): unknown;
  end(force: boolean, cb?: () => void): unknown;
}

export interface ConnectOptions {
  readonly host: string;
  readonly port: number;
  readonly clientId: string;
  readonly cert: string;
  readonly key: string;
}

export type ConnectFn = (options: ConnectOptions) => MqttClientLike;

export interface MqttHandlers {
  /** The broker granted the subscription (Ready). Called again after each re-subscribe (7.2). */
  onReady(): void;
  /** A message, delivered only after onReady for the same connection. */
  onMessage(payload: Uint8Array, retain: boolean): void;
  /** A connect attempt failed or the connection raised an error (4.5). */
  onConnectError(err: unknown): void;
  /** The broker rejected the subscription (4.6). */
  onSubscriptionRejected(): void;
  /** An established connection was lost after Ready was reached (6.7, 8.4). Not called on failed connect or rejection. */
  onOffline(): void;
}

export interface MqttConnectionConfig {
  readonly endpoint: string;
  readonly thingName: string;
  readonly topic: string;
  readonly cert: string;
  readonly key: string;
  readonly handlers: MqttHandlers;
  readonly reconnectDelayMs?: number;
  readonly closeBoundMs?: number;
  /** Test seam: create the client. */
  readonly connectFn?: ConnectFn;
}

export interface MqttConnection {
  /** Stop reconnecting and close the current connection, bounded by the close bound. Safe to call twice. */
  close(): Promise<void>;
}

/** Default client factory. Library reconnect is off; the broker certificate is checked against the runtime's trust roots (4.2). */
export const defaultConnect: ConnectFn = (o) =>
  mqtt.connect({
    protocol: "mqtts",
    host: o.host,
    port: o.port,
    clientId: o.clientId,
    cert: o.cert,
    key: o.key,
    // No `ca`: Node's bundled roots validate the broker (4.2). Never disable verification.
    rejectUnauthorized: true,
    protocolVersion: 4,
    clean: true,
    reconnectPeriod: 0,
    connectTimeout: 30_000,
  }) as unknown as MqttClientLike;

export function startMqttConnection(config: MqttConnectionConfig): MqttConnection {
  const {
    endpoint,
    thingName,
    topic,
    cert,
    key,
    handlers,
    reconnectDelayMs = RECONNECT_DELAY_MS,
    closeBoundMs = CLOSE_BOUND_MS,
    connectFn = defaultConnect,
  } = config;
  // Built once and reused for every reconnect (design "Secrets stay in memory").
  const options: ConnectOptions = { host: endpoint, port: MQTT_PORT, clientId: thingName, cert, key };

  let closed = false;
  let current: MqttClientLike | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function scheduleReconnect(): void {
    if (closed || timer !== undefined) return;
    timer = setTimeout(() => {
      timer = undefined;
      attempt();
    }, reconnectDelayMs);
  }

  function endClient(client: MqttClientLike): void {
    try {
      client.end(true);
    } catch {
      // Closing a broken client must not throw into the loop.
    }
  }

  function attempt(): void {
    if (closed) return;
    let client: MqttClientLike;
    try {
      client = connectFn(options);
    } catch (err) {
      handlers.onConnectError(err);
      scheduleReconnect();
      return;
    }
    current = client;
    let connected = false;
    let ready = false;
    let finished = false; // this attempt already handed over to the reconnect path
    const queue: Array<{ payload: Uint8Array; retain: boolean }> = [];
    const live = (): boolean => !closed && current === client;

    function finish(): void {
      if (finished) return;
      finished = true;
      endClient(client);
      scheduleReconnect();
    }

    client.on("connect", () => {
      if (!live() || finished) return;
      connected = true;
      client.subscribe(topic, { qos: 1 }, (err, granted) => {
        if (!live() || finished) return;
        const rejected =
          err !== null && err !== undefined
            ? true
            : !granted || granted.length === 0 || granted.some((g) => g.qos === 128 || g.qos > 2);
        if (rejected) {
          // Rejection is not a loss after Ready: no offline signal (6.7, 8.4).
          finished = true;
          queue.length = 0;
          handlers.onSubscriptionRejected();
          endClient(client);
          scheduleReconnect();
          return;
        }
        ready = true;
        handlers.onReady();
        const pending = queue.splice(0, queue.length);
        for (const m of pending) {
          if (!live() || finished) return;
          handlers.onMessage(m.payload, m.retain);
        }
      });
    });

    client.on("message", (_topic, payload, packet) => {
      if (!live() || finished) return;
      const retain = packet?.retain === true;
      if (!ready) {
        queue.push({ payload, retain });
        return;
      }
      handlers.onMessage(payload, retain);
    });

    client.on("error", (err) => {
      if (!live() || finished) return;
      handlers.onConnectError(err);
      // A failure before the connection is up ends this attempt; after that, the close event follows.
      if (!connected) finish();
    });

    client.on("close", () => {
      if (!live() || finished) return;
      const wasReady = ready;
      finished = true;
      scheduleReconnect();
      if (wasReady) handlers.onOffline();
    });
  }

  attempt();

  return {
    async close(): Promise<void> {
      if (closed) return;
      closed = true;
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      const client = current;
      current = undefined;
      if (!client) return;
      await new Promise<void>((resolve) => {
        const bound = setTimeout(() => {
          endClient(client);
          resolve();
        }, closeBoundMs);
        try {
          client.end(false, () => {
            clearTimeout(bound);
            resolve();
          });
        } catch {
          clearTimeout(bound);
          resolve();
        }
      });
    },
  };
}
