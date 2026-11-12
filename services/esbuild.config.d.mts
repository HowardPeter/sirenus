export interface BuildAllOptions {
  /** Handler name -> entry file, relative to workDir. Output is `<outDir>/<name>.mjs`. */
  entries?: Record<string, string>;
  /** Output folder; relative paths resolve against workDir. */
  outDir?: string;
  /** Folder that entries resolve against. Defaults to the services folder. */
  workDir?: string;
}

export interface BuildAllResult {
  built: string[];
  failed: string[];
}

export function buildAll(options?: BuildAllOptions): Promise<BuildAllResult>;
