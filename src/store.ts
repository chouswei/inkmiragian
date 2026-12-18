import { spawn } from "node:child_process";
import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * INK-R16. Secrets (account tokens, legacy desk keys) live in the OS keychain, else in a 0600 file inside a
 * 0700 directory. Only the CLI writes them (INK-R17); no MCP tool reads or returns a secret.
 */
export interface SecretStore {
  kind: "keychain" | "file";
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
}

const SAFE = /^[A-Za-z0-9._:-]{1,96}$/;
const fileName = (key: string): string => {
  if (!SAFE.test(key)) throw new Error("secret key name is not valid");
  return key.replace(/:/g, "_") + ".secret";
};

/** Writes mode 0600 in a 0700 directory, also when the file already existed (a permissive umask must not widen it). */
export async function writePrivate(dir: string, name: string, data: string): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700);
  const p = join(dir, name);
  await writeFile(p, data, { mode: 0o600 });
  await chmod(p, 0o600);
}

export class FileSecretStore implements SecretStore {
  readonly kind = "file" as const;
  constructor(private readonly dir: string) {}
  async get(key: string): Promise<string | null> {
    try {
      return await readFile(join(this.dir, fileName(key)), "utf8");
    } catch {
      return null;
    }
  }
  async set(key: string, value: string): Promise<void> {
    await writePrivate(this.dir, fileName(key), value);
  }
  async delete(key: string): Promise<void> {
    await rm(join(this.dir, fileName(key)), { force: true });
  }
}

export type Exec = (cmd: string, args: string[], stdin?: string) => Promise<{ code: number; stdout: string }>;

/** Runs a program, feeding the secret on stdin so it never shows in the process list. */
export const execStdin: Exec = (cmd, args, stdin) =>
  new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ["pipe", "pipe", "ignore"] });
    let out = "";
    p.stdout.on("data", (d: Buffer) => (out += d.toString("utf8")));
    p.on("error", reject);
    p.on("close", (code) => resolve({ code: code ?? 1, stdout: out }));
    p.stdin.end(stdin ?? "");
  });

/** Linux Secret Service through `secret-tool` (libsecret). The secret goes through stdin only. */
export class SecretToolStore implements SecretStore {
  readonly kind = "keychain" as const;
  constructor(private readonly exec: Exec = execStdin) {}
  private attrs(key: string): string[] {
    if (!SAFE.test(key)) throw new Error("secret key name is not valid");
    return ["service", "inkmiragian", "key", key];
  }
  async get(key: string): Promise<string | null> {
    const r = await this.exec("secret-tool", ["lookup", ...this.attrs(key)]);
    return r.code === 0 && r.stdout !== "" ? r.stdout : null;
  }
  async set(key: string, value: string): Promise<void> {
    const r = await this.exec("secret-tool", ["store", "--label=inkmiragian", ...this.attrs(key)], value);
    if (r.code !== 0) throw new Error("the keychain refused the write");
  }
  async delete(key: string): Promise<void> {
    await this.exec("secret-tool", ["clear", ...this.attrs(key)]);
  }
}

/**
 * Picks the keychain when one is usable, else the 0600 file store. INKMIRAGIAN_KEYCHAIN=off forces the file.
 * macOS and Windows use the file fallback in v1 (their keychain CLIs take the secret as an argument, which
 * would show in the process list).
 */
export async function openStore(dir: string, env: NodeJS.ProcessEnv = process.env, exec: Exec = execStdin): Promise<SecretStore> {
  const file = new FileSecretStore(join(dir, "secrets"));
  if (env.INKMIRAGIAN_KEYCHAIN === "off" || process.platform !== "linux") return file;
  try {
    const kc = new SecretToolStore(exec);
    await kc.set("probe", "ok"); // a real round trip: secret-tool exits 1 for "not found" and for "no session"
    const ok = (await kc.get("probe")) === "ok";
    await kc.delete("probe");
    if (ok) return kc;
  } catch {
    /* no secret-tool */
  }
  return file;
}
