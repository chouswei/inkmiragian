/**
 * INK-R111 to INK-R126: the rename from inkmiragian to systemiragian. The legacy names that stay readable (INK-R113,
 * INK-R116, INK-R118, INK-R120) and the one-per-process stderr notices they raise (INK-R125) live here. They are kept
 * through every 0.x release (INK-R126).
 */
import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";

export const NAME = "systemiragian";
export const LEGACY_NAME = "inkmiragian";

export type Say = (line: string) => void;
/** INK-R125: the default sink of every notice. */
export const stderrSay: Say = (l) => void process.stderr.write(l + "\n");

const said = new Set<string>();

/** INK-R125: at most one notice per legacy interface in this process. `say` must write to stderr. */
export function noticeOnce(legacyInterface: string, line: string, say: Say = stderrSay): void {
  if (said.has(legacyInterface)) return;
  said.add(legacyInterface);
  say(`${NAME}: ${line}`);
}

/** Test seam: forgets which notices this process already printed. */
export const resetNotices = (): void => said.clear();

/**
 * INK-R113: called with process.argv[1]; says so when the deprecated command name started the process. Both bin names
 * point at the same file, so the invoked name is the only difference.
 */
export function announceAlias(argv1: string | undefined, say: Say = stderrSay): void {
  if (argv1 === undefined || basename(argv1).replace(/\.(cmd|ps1|exe)$/i, "") !== LEGACY_NAME) return;
  noticeOnce("cli", `the command ${LEGACY_NAME} is deprecated; use ${NAME}`, say);
}

export type EnvSuffix = "CONFIG_DIR" | "KEYCHAIN" | "ATELIER_SESSION";

/**
 * INK-R115, INK-R116: SYSTEMIRAGIAN_<suffix> when non-empty, else a non-empty INKMIRAGIAN_<suffix> with a warning that
 * names both variables and never the value. `name` is the variable the value came from, for refusal texts.
 */
export function envVar(env: NodeJS.ProcessEnv, suffix: EnvSuffix, say: Say = stderrSay): { name: string; value: string | undefined } {
  const name = `SYSTEMIRAGIAN_${suffix}`;
  const legacy = `INKMIRAGIAN_${suffix}`;
  if (env[name]) return { name, value: env[name] };
  const old = env[legacy];
  if (!old) return { name, value: undefined };
  noticeOnce(`env:${suffix}`, `${legacy} is deprecated; set ${name} instead`, say);
  return { name: legacy, value: old };
}

/**
 * INK-R117, INK-R118: with no directory in the environment, `systemiragian` under the configuration base; a legacy
 * `inkmiragian` directory there is used in place only while the new one does not exist. Nothing is moved or deleted.
 */
export function defaultConfigDir(env: NodeJS.ProcessEnv, say: Say = stderrSay): string {
  const base = env.XDG_CONFIG_HOME || join(env.HOME || homedir(), ".config");
  const dir = join(base, NAME);
  const legacy = join(base, LEGACY_NAME);
  if (existsSync(dir) || !statSync(legacy, { throwIfNoEntry: false })?.isDirectory()) return dir;
  noticeOnce("configDir", `using the legacy configuration directory ${legacy}; the new name is ${dir}`, say);
  return legacy;
}
