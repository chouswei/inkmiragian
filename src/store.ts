import { spawn } from "node:child_process";
import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Refusal } from "./errors.js";
import { envVar, LEGACY_NAME, NAME, noticeOnce, stderrSay, type Say } from "./rename.js";

/**
 * INK-R16. Secrets (account tokens, legacy desk keys) live in the OS keychain; with none usable they fall back to a 0600 file inside a
 * 0700 directory (SYSTEMIRAGIAN_KEYCHAIN: auto, keychain or file). Only the CLI writes them (INK-R17); no MCP tool reads or returns a secret.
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

export type Exec = (cmd: string, args: string[], stdin?: string) => Promise<{ code: number; stdout: string; stderr?: string }>;

/** Runs a program, feeding the secret on stdin so it never shows in the process list. Its stderr is read, never shown. */
export const execStdin: Exec = (cmd, args, stdin) =>
  new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    let err = "";
    p.stdout.on("data", (d: Buffer) => (out += d.toString("utf8")));
    p.stderr.on("data", (d: Buffer) => (err += d.toString("utf8")));
    p.on("error", reject);
    p.on("close", (code) => resolve({ code: code ?? 1, stdout: out, stderr: err }));
    // A program that exits without reading its input breaks the pipe; its exit code says how it ended.
    p.stdin.on("error", () => {});
    p.stdin.end(stdin ?? "");
  });

/** A keychain entry: its value, or that there is none. `value: null` with `missing: false` is an unreadable entry. */
export type Entry = { missing: true } | { missing: false; value: string | null };

/** INK-R120: a keychain error is reported; it is never taken for a missing entry. The program's own text is not repeated. */
const keychainFailed = (doing: "read" | "delete"): Refusal => new Refusal("noKeychain", `the OS keychain could not ${doing} the credential; unlock it and try again`);

/**
 * INK-R119, INK-R120: entries are written under the systemiragian name. A read that finds none there reads the legacy
 * inkmiragian entry, and a delete removes both, so a logout cannot bring an old credential back.
 */
export abstract class KeychainStore implements SecretStore {
  readonly kind = "keychain" as const;
  constructor(
    protected readonly exec: Exec = execStdin,
    private readonly say: Say = stderrSay,
  ) {}
  protected abstract read(name: string, key: string): Promise<Entry>;
  protected abstract write(key: string, value: string): Promise<void>;
  protected abstract remove(name: string, key: string): Promise<void>;
  private check(key: string): void {
    if (!SAFE.test(key)) throw new Error("secret key name is not valid");
  }
  async get(key: string): Promise<string | null> {
    this.check(key);
    const now = await this.read(NAME, key);
    if (!now.missing) return now.value;
    const old = await this.read(LEGACY_NAME, key);
    if (old.missing || old.value === null) return null;
    noticeOnce("keychain", `read a credential from the legacy ${LEGACY_NAME} keychain entry; new writes use ${NAME}`, this.say);
    return old.value;
  }
  async set(key: string, value: string): Promise<void> {
    this.check(key);
    await this.write(key, value);
  }
  async delete(key: string): Promise<void> {
    this.check(key);
    const done = await Promise.allSettled([this.remove(NAME, key), this.remove(LEGACY_NAME, key)]);
    for (const r of done) if (r.status === "rejected") throw r.reason;
  }
  /** INK-R16: a real round trip under the new name only. */
  async probe(): Promise<boolean> {
    await this.write("probe", "ok");
    const r = await this.read(NAME, "probe");
    await this.remove(NAME, "probe");
    return !r.missing && r.value === "ok";
  }
}

/** Linux Secret Service through `secret-tool` (libsecret). The secret goes through stdin only. */
export class SecretToolStore extends KeychainStore {
  private attrs(name: string, key: string): string[] {
    return ["service", name, "key", key];
  }
  /** secret-tool exits 1 for "not found" and for a failure; only a failure prints a `secret-tool:` line. */
  private failed(r: { code: number; stderr?: string }): boolean {
    return r.code !== 0 && (r.code !== 1 || /^secret-tool:/m.test(r.stderr ?? ""));
  }
  protected async read(name: string, key: string): Promise<Entry> {
    const r = await this.exec("secret-tool", ["lookup", ...this.attrs(name, key)]);
    if (this.failed(r)) throw keychainFailed("read");
    return r.code === 0 && r.stdout !== "" ? { missing: false, value: r.stdout } : { missing: true };
  }
  protected async write(key: string, value: string): Promise<void> {
    const r = await this.exec("secret-tool", ["store", `--label=${NAME}`, ...this.attrs(NAME, key)], value);
    if (r.code !== 0) throw new Error("the keychain refused the write");
  }
  protected async remove(name: string, key: string): Promise<void> {
    if (this.failed(await this.exec("secret-tool", ["clear", ...this.attrs(name, key)]))) throw keychainFailed("delete");
  }
}

/** `security` exit code for errSecItemNotFound. */
const MAC_NOT_FOUND = 44;

/**
 * macOS Keychain through `security -i`: the command, with the secret hex-encoded, goes in on stdin, so the secret
 * never shows in the process list (`add-generic-password -w <secret>` on argv would).
 */
export class MacKeychainStore extends KeychainStore {
  protected async read(name: string, key: string): Promise<Entry> {
    const r = await this.exec("security", ["find-generic-password", "-s", name, "-a", key, "-w"]);
    if (r.code === MAC_NOT_FOUND) return { missing: true };
    if (r.code !== 0) throw keychainFailed("read");
    const hex = r.stdout.trim();
    return { missing: false, value: /^[0-9a-f]+$/.test(hex) ? Buffer.from(hex, "hex").toString("utf8") : null };
  }
  protected async write(key: string, value: string): Promise<void> {
    const hex = Buffer.from(value, "utf8").toString("hex");
    const r = await this.exec("security", ["-i"], `add-generic-password -U -s ${NAME} -a ` + key + " -w " + hex + "\n");
    if (r.code !== 0) throw new Error("the keychain refused the write");
  }
  protected async remove(name: string, key: string): Promise<void> {
    const r = await this.exec("security", ["delete-generic-password", "-s", name, "-a", key]);
    if (r.code !== 0 && r.code !== MAC_NOT_FOUND) throw keychainFailed("delete");
  }
}

const WIN_PRELUDE = [
  "$ErrorActionPreference='Stop'",
  "Add-Type -TypeDefinition @'",
  "using System;using System.Runtime.InteropServices;",
  "public static class InkCred{",
  " [StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)]public struct CRED{public int Flags;public int Type;public string TargetName;public string Comment;public long LastWritten;public int BlobSize;public IntPtr Blob;public int Persist;public int AttrCount;public IntPtr Attrs;public string Alias;public string User;}",
  " [DllImport(\"advapi32.dll\",CharSet=CharSet.Unicode,SetLastError=true)]static extern bool CredWriteW(ref CRED c,int f);",
  " [DllImport(\"advapi32.dll\",CharSet=CharSet.Unicode,SetLastError=true)]static extern bool CredReadW(string t,int ty,int f,out IntPtr p);",
  " [DllImport(\"advapi32.dll\",CharSet=CharSet.Unicode,SetLastError=true)]static extern bool CredDeleteW(string t,int ty,int f);",
  " [DllImport(\"advapi32.dll\")]static extern void CredFree(IntPtr p);",
  " public static void Set(string t,byte[] b){var c=new CRED();c.Type=1;c.TargetName=t;c.BlobSize=b.Length;c.Blob=Marshal.AllocHGlobal(b.Length);Marshal.Copy(b,0,c.Blob,b.Length);c.Persist=2;c.User=\"systemiragian\";try{if(!CredWriteW(ref c,0))throw new Exception(\"write\");}finally{Marshal.FreeHGlobal(c.Blob);}}",
  " public static string Get(string t){IntPtr p;if(!CredReadW(t,1,0,out p)){if(Marshal.GetLastWin32Error()==1168)return \"-\";throw new Exception(\"read\");}try{var c=(CRED)Marshal.PtrToStructure(p,typeof(CRED));var b=new byte[c.BlobSize];Marshal.Copy(c.Blob,b,0,c.BlobSize);return BitConverter.ToString(b).Replace(\"-\",\"\").ToLower();}finally{CredFree(p);}}",
  " public static string Del(string t){if(!CredDeleteW(t,1,0)&&Marshal.GetLastWin32Error()!=1168)throw new Exception(\"delete\");return \"ok\";}",
  "}",
  "'@",
  "",
].join("\n");

/** Windows Credential Manager through PowerShell and advapi32. The script, with the secret hex-encoded, goes in on stdin. */
export class WindowsCredStore extends KeychainStore {
  private run(script: string) {
    return this.exec("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", "-"], WIN_PRELUDE + script + "\n");
  }
  private target(name: string, key: string): string {
    return name + ":" + key;
  }
  protected async read(name: string, key: string): Promise<Entry> {
    const r = await this.run("[Console]::Out.Write([InkCred]::Get('" + this.target(name, key) + "'))");
    const out = r.stdout.trim();
    if (r.code === 0 && out === "-") return { missing: true };
    if (r.code !== 0 || !/^[0-9a-f]+$/.test(out)) throw keychainFailed("read");
    return { missing: false, value: Buffer.from(out, "hex").toString("utf8") };
  }
  protected async write(key: string, value: string): Promise<void> {
    const hex = Buffer.from(value, "utf8").toString("hex");
    const r = await this.run(
      "$h='" + hex + "';$b=New-Object byte[] ($h.Length/2);for($i=0;$i -lt $b.Length;$i++){$b[$i]=[Convert]::ToByte($h.Substring(2*$i,2),16)};[InkCred]::Set('" + this.target(NAME, key) + "',$b)",
    );
    if (r.code !== 0) throw new Error("the keychain refused the write");
  }
  protected async remove(name: string, key: string): Promise<void> {
    const r = await this.run("[Console]::Out.Write([InkCred]::Del('" + this.target(name, key) + "'))");
    if (r.code !== 0 || r.stdout.trim() !== "ok") throw keychainFailed("delete");
  }
}

/**
 * INK-R16. Picks the secret store. SYSTEMIRAGIAN_KEYCHAIN (INK-R115; INK-R116 reads INKMIRAGIAN_KEYCHAIN): unset or `auto` = the OS keychain (macOS Keychain, Windows
 * Credential Manager, libsecret) after a real round trip, else the 0600 token file in a 0700 directory with ONE stderr
 * notice; `file` (or the old name `off`) = that file without a keychain probe or notice; `keychain` = keychain only,
 * refusing noKeychain when none is usable. Token values are never logged.
 */
export async function openStore(
  dir: string,
  env: NodeJS.ProcessEnv = process.env,
  exec: Exec = execStdin,
  platform: NodeJS.Platform = process.platform,
  say: Say = stderrSay,
): Promise<SecretStore> {
  const { name: variable, value: mode } = envVar(env, "KEYCHAIN", say);
  const fileDir = join(dir, "secrets");
  if (mode === "file" || mode === "off") return new FileSecretStore(fileDir);
  if (mode !== undefined && mode !== "" && mode !== "auto" && mode !== "keychain") {
    throw new Refusal("usage", variable + " must be auto, keychain or file.");
  }
  const kc: KeychainStore | null =
    platform === "linux" ? new SecretToolStore(exec, say) : platform === "darwin" ? new MacKeychainStore(exec, say) : platform === "win32" ? new WindowsCredStore(exec, say) : null;
  if (kc) {
    try {
      if (await kc.probe()) return kc; // a real round trip: secret-tool exits 1 for both "not found" and "no session"
    } catch {
      /* the keychain program is missing */
    }
  }
  if (mode === "keychain") {
    const how =
      platform === "linux"
        ? "install libsecret (secret-tool) and unlock a Secret Service such as GNOME Keyring or KWallet"
        : platform === "darwin"
          ? "unlock the login keychain"
          : platform === "win32"
            ? "make PowerShell available"
            : "use macOS, Windows or Linux with libsecret";
    throw new Refusal("noKeychain", "no OS keychain is available and " + variable + " is set to keychain, which forbids the token file; " + how + ", or set it to file.");
  }
  say(
    "systemiragian: no usable OS keychain; tokens are stored in 0600 files under " + fileDir +
      ". Set SYSTEMIRAGIAN_KEYCHAIN to keychain to require the keychain, or to file to use files without this notice.",
  );
  return new FileSecretStore(fileDir);
}
