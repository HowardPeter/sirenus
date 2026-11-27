// Messages between the light sender and the heartbeat Worker. Kept apart from the Worker file so
// importing it on the main thread has no side effect.
export type HeartbeatCommand = { readonly type: "start"; readonly intervalMs: number } | { readonly type: "stop" };

export const HEARTBEAT_TICK = "tick";
