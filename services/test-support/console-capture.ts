import { vi, type MockInstance } from "vitest";

export type ConsoleMethod = "log" | "warn" | "error";

export interface CapturedLine {
  /** The console method that was called. */
  method: ConsoleMethod;
  /** The raw first argument (all arguments joined by a space when more than one). */
  raw: string;
  /** The raw line parsed as a JSON object, or undefined when it is not a JSON object. */
  parsed: Record<string, unknown> | undefined;
}

export interface ConsoleCapture {
  /** All captured lines in call order across the three methods. */
  lines(): CapturedLine[];
  /** Captured lines whose parsed `msg` equals the given value. */
  byMsg(msg: string): CapturedLine[];
  /** Forget captured lines but keep spying. */
  clear(): void;
  /** Restore the original console methods. */
  restore(): void;
}

const METHODS: readonly ConsoleMethod[] = ["log", "warn", "error"];

function toRaw(args: unknown[]): string {
  return args.map((a) => (typeof a === "string" ? a : String(a))).join(" ");
}

function tryParse(raw: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(raw);
    if (typeof value === "object" && value !== null && !Array.isArray(value)) {
      return value as Record<string, unknown>;
    }
  } catch {
    // not JSON
  }
  return undefined;
}

/**
 * Spy on console.log, console.warn and console.error without printing.
 * Call `restore()` (for example in afterEach) when finished.
 */
export function captureConsole(): ConsoleCapture {
  const captured: CapturedLine[] = [];
  const spies: MockInstance[] = [];

  for (const method of METHODS) {
    const spy = vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      const raw = toRaw(args);
      captured.push({ method, raw, parsed: tryParse(raw) });
    });
    spies.push(spy);
  }

  return {
    lines: () => [...captured],
    byMsg: (msg) => captured.filter((l) => l.parsed?.["msg"] === msg),
    clear: () => {
      captured.length = 0;
    },
    restore: () => {
      for (const spy of spies) spy.mockRestore();
    },
  };
}
