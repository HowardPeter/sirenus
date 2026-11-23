// Stdout and stderr writers. Each call writes one line; the writer adds the newline.
// In `probe` and `retained` mode the shell writes only JSON Lines to stdout (7.1).

export interface Sinks {
  /** Write one line to stdout. The callback runs when the data is flushed. */
  out(line: string, done?: () => void): void;
  /** Write one line to stderr. */
  err(line: string, done?: () => void): void;
}

export interface WritableLike {
  write(chunk: string, cb?: (error?: Error | null) => void): unknown;
}

export function createSinks(
  stdout: WritableLike = process.stdout,
  stderr: WritableLike = process.stderr,
): Sinks {
  return {
    out(line, done) {
      stdout.write(`${line}\n`, () => done?.());
    },
    err(line, done) {
      stderr.write(`${line}\n`, () => done?.());
    },
  };
}

/** Resolves once the pending stdout write is flushed, so a piped line is never lost on exit. */
export function writeOutLine(sinks: Sinks, line: string): Promise<void> {
  return new Promise((resolve) => sinks.out(line, resolve));
}
