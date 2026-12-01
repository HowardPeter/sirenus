// Heartbeat timer of the Phone_Relay in a dedicated Web Worker (7.9), same mechanism as
// `web/src/light/heartbeat.worker.ts`: worker timers are throttled far less than main-thread
// timers in background tabs. The worker only counts time; the relay sends the heartbeat.

import { HEARTBEAT_TICK, type HeartbeatCommand } from "../light/heartbeat-protocol";

interface WorkerScope {
  postMessage(message: unknown): void;
  onmessage: ((event: { data: unknown }) => void) | null;
}

const scope = self as unknown as WorkerScope;
let handle: ReturnType<typeof setInterval> | undefined;

function stop(): void {
  if (handle !== undefined) {
    clearInterval(handle);
    handle = undefined;
  }
}

scope.onmessage = (event) => {
  const command = event.data as HeartbeatCommand;
  if (command.type === "start") {
    stop();
    handle = setInterval(() => scope.postMessage(HEARTBEAT_TICK), command.intervalMs);
  } else if (command.type === "stop") {
    stop();
  }
};
