// Entry point: wires the I/O shell to the pure core. Owns the clock, colour detection, the schema
// validator, the Timeout, signals and the single exit path (design "Timers and signals", "Exit once").
import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import Ajv2020Module from "ajv/dist/2020.js";
import addFormatsModule from "ajv-formats";
import { parseArgs, type Settings } from "./core/args.ts";
import {
  connectErrorLine,
  errorCode,
  LINE_PREFIX,
  neverReadyLine,
  noRetainedMessageLine,
  setupErrorLine,
  subscriptionRejectedLine,
} from "./core/errors.ts";
import * as probe from "./core/lines.ts";
import { parseOutputs, resolveThingName } from "./core/outputs.ts";
import { step, type AppliedState, type Validator } from "./core/rules.ts";
import * as show from "./core/show.ts";
import { startMqttConnection, type MqttConnection, type MqttConnectionConfig } from "./io/mqtt.ts";
import { readDeviceCredentials, SsmReadError, type DeviceCredentials } from "./io/ssm.ts";
import { createSinks, type Sinks } from "./io/sinks.ts";

// ajv and ajv-formats are CommonJS; take the default export whichever way the loader hands it over.
const Ajv2020 = (Ajv2020Module as any).default ?? Ajv2020Module;
const addFormats = (addFormatsModule as any).default ?? addFormatsModule;

/** Contract schema, read at run time from the repo and never copied (design Decisions). */
const SCHEMA_URL = new URL("../../../contracts/device-signal/v0/schema.json", import.meta.url);

/** Everything the shell takes from the outside world. Tests pass fakes. */
export interface MainDeps {
  readonly argv: readonly string[];
  readonly sinks: Sinks;
  readonly stdoutIsTty: boolean;
  /** Wall clock in ms. */
  readonly now: () => number;
  readonly readTextFile: (path: string | URL) => string;
  readonly readCredentials: (region: string, prefix: string, name: string) => Promise<DeviceCredentials>;
  readonly startConnection: (config: MqttConnectionConfig) => MqttConnection;
  /** Register a handler for interrupt and termination signals. */
  readonly onSignal: (handler: () => void) => void;
  readonly setTimer: (fn: () => void, ms: number) => unknown;
  readonly clearTimer: (handle: unknown) => void;
  /** Ends the process. Called once. */
  readonly exit: (code: number) => void;
}

export function realDeps(): MainDeps {
  return {
    argv: process.argv.slice(2),
    sinks: createSinks(),
    stdoutIsTty: process.stdout.isTTY === true,
    now: () => Date.now(),
    readTextFile: (p) => readFileSync(p, "utf8"),
    readCredentials: (region, prefix, name) => readDeviceCredentials(region, prefix, name),
    startConnection: startMqttConnection,
    onSignal: (handler) => {
      process.on("SIGINT", handler);
      process.on("SIGTERM", handler);
    },
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
    exit: (code) => {
      process.exitCode = code;
      process.exit(code);
    },
  };
}

function buildValidator(deps: MainDeps): Validator {
  const schema = JSON.parse(deps.readTextFile(SCHEMA_URL));
  const ajv = new Ajv2020({ strict: true, allErrors: true });
  addFormats(ajv);
  const validate = ajv.compile(schema);
  return (data) => validate(data) === true;
}

/** Thrown for failures before any connection; carries the ready-to-write stderr line. */
class SetupFailure extends Error {
  readonly line: string;
  constructor(line: string) {
    super(line);
    this.line = line;
  }
}

function setupFailure(kind: string, message: string): SetupFailure {
  return new SetupFailure(setupErrorLine({ kind, message }));
}

export async function main(deps: MainDeps): Promise<void> {
  const startMs = deps.now();
  const { sinks } = deps;

  let done = false; // an exit has been decided; later events are ignored
  let readyEver = false;
  let connection: MqttConnection | undefined;
  let timer: unknown;
  let mode: Settings["mode"] | undefined;

  /** The one exit path. The first caller wins. Stdout is flushed before the process ends. */
  function finish(code: number, opts: { out?: string; err?: string } = {}): void {
    if (done) return;
    done = true;
    if (timer !== undefined) deps.clearTimer(timer);
    void (async () => {
      if (opts.err !== undefined) await new Promise<void>((r) => sinks.err(opts.err as string, r));
      if (opts.out !== undefined) await new Promise<void>((r) => sinks.out(opts.out as string, r));
      try {
        await connection?.close();
      } catch {
        // A failed close must not block the exit.
      }
      deps.exit(code);
    })();
  }

  // Signals are installed first, so a signal during startup is handled (6.8, 9.2, 9.8).
  deps.onSignal(() => finish(mode === "retained" ? 1 : 0));

  const parsed = parseArgs(deps.argv, deps.stdoutIsTty);
  if (!parsed.ok) {
    finish(1, { err: setupErrorLine(parsed.error) });
    return;
  }
  const settings = parsed.settings;
  mode = settings.mode;

  // Timeout counts from process start. `show` has no timer.
  if (settings.mode !== "show" && settings.timeoutSeconds !== null) {
    const seconds = settings.timeoutSeconds;
    const remaining = Math.max(0, seconds * 1000 - (deps.now() - startMs));
    timer = deps.setTimer(() => {
      timer = undefined;
      if (!readyEver) finish(1, { err: neverReadyLine(seconds) });
      else if (settings.mode === "probe") finish(0);
      else finish(1, { err: noRetainedMessageLine(seconds) });
    }, remaining);
  }

  let creds: DeviceCredentials;
  let thingName: string;
  let outputs: ReturnType<typeof unwrapOutputs>;
  let validate: Validator;
  try {
    validate = buildValidator(deps);
    outputs = unwrapOutputs(deps, settings.outputsPath);
    const thing = resolveThingName(outputs.beaconDevices, settings.name);
    if (!thing.ok) throw setupFailure(thing.error.kind, thing.error.message);
    thingName = thing.value;
    creds = await deps.readCredentials(outputs.region, outputs.deviceParamPrefix, settings.name);
  } catch (err) {
    if (err instanceof SetupFailure) finish(1, { err: err.line });
    else if (err instanceof SsmReadError) finish(1, { err: err.line });
    else finish(1, { err: `${LINE_PREFIX}startup failed: ${errorCode(err)}` });
    return;
  }
  if (done) return; // a signal or the Timeout ended the run during startup: no connection

  let applied: AppliedState = null;
  let pairs: probe.AnnouncedPairs = probe.emptyPairs;
  const color = settings.color;
  const clock = (): Date => new Date(deps.now());

  function handleMessage(payload: Uint8Array, retain: boolean): void {
    if (done) return;
    const result = step(applied, payload, validate);
    applied = result.state;
    const d = result.decision;
    const nowMs = deps.now();

    if (settings.mode === "retained") {
      // First message wins; finish() sets `done` before anything is written.
      if (d.kind === "applied") finish(0, { out: probe.levelLine(d.message, retain, nowMs) });
      else if (d.kind === "no-signal") finish(0, { out: probe.noSignalLine() });
      else finish(0, { out: probe.invalidLine() });
      return;
    }

    const isShow = settings.mode === "show";
    switch (d.kind) {
      case "applied": {
        const mark = probe.markPair(pairs, d.message);
        pairs = mark.seen;
        if (!mark.isNew) return;
        sinks.out(isShow ? show.levelLine(d.message, clock(), color) : probe.levelLine(d.message, retain, nowMs));
        return;
      }
      case "dropped":
        sinks.out(isShow ? show.droppedLine(d.message, clock()) : probe.dropLine(d.message));
        return;
      case "invalid":
        sinks.out(isShow ? show.invalidLine(clock()) : probe.invalidLine());
        return;
      case "no-signal":
        sinks.out(isShow ? show.noSignalLine(clock()) : probe.noSignalLine());
        return;
    }
  }

  connection = deps.startConnection({
    endpoint: outputs.iotEndpoint,
    thingName,
    topic: outputs.signalTopic,
    cert: creds.cert,
    key: creds.key,
    handlers: {
      onReady() {
        if (done) return;
        readyEver = true;
        if (settings.mode === "show") sinks.out(show.connectedLine(clock()));
        else if (settings.mode === "probe") sinks.out(probe.readyLine(thingName));
      },
      onMessage: handleMessage,
      onConnectError(err) {
        if (!done) sinks.err(connectErrorLine(err));
      },
      onSubscriptionRejected() {
        if (!done) sinks.err(subscriptionRejectedLine(outputs.signalTopic));
      },
      onOffline() {
        if (done) return;
        if (settings.mode === "show") sinks.out(show.offlineLine(clock()));
        else if (settings.mode === "probe") sinks.out(probe.offlineLine());
      },
    },
  });
  // An exit decided while the connection was being created still closes it.
  if (done) void connection.close();
}

/** Read and validate the Outputs_File; throws SetupFailure naming the file or value (3.1, 3.5). */
function unwrapOutputs(deps: MainDeps, path: string) {
  let text: string;
  try {
    text = deps.readTextFile(path);
  } catch {
    throw setupFailure("outputs-invalid", `outputs file ${path} is missing or unreadable`);
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw setupFailure("outputs-invalid", `outputs file ${path} is not valid JSON`);
  }
  const res = parseOutputs(json, path);
  if (!res.ok) throw setupFailure(res.error.kind, res.error.message);
  return res.value;
}

function isEntryPoint(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isEntryPoint()) {
  void main(realDeps());
}
