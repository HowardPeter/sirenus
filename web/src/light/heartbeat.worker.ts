// Heartbeat timer in a dedicated Web Worker (20.2, 20.9). Worker timers are throttled far less
// than main-thread timers in background tabs. The worker only counts time; the sender builds
// and sends the State_Message. Fixed interval, no jitter (20.6).

import { HEARTBEAT_TICK, type HeartbeatCommand } from "./heartbeat-protocol";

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
