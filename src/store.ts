import { spawn } from "node:child_process";
import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Refusal } from "./errors.js";

/**
 * INK-R16. Secrets (account tokens, legacy desk keys) live in the OS keychain; with none usable they fall back to a 0600 file inside a
 * 0700 directory (INKMIRAGIAN_KEYCHAIN: auto, keychain or file). Only the CLI writes them (INK-R17); no MCP tool reads or returns a secret.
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
 * macOS Keychain through `security -i`: the command, with the secret hex-encoded, goes in on stdin, so the secret
 * never shows in the process list (`add-generic-password -w <secret>` on argv would).
 */
export class MacKeychainStore implements SecretStore {
  readonly kind = "keychain" as const;
  constructor(private readonly exec: Exec = execStdin) {}
  private check(key: string): void {
    if (!SAFE.test(key)) throw new Error("secret key name is not valid");
  }
  async get(key: string): Promise<string | null> {
    this.check(key);
    const r = await this.exec("security", ["find-generic-password", "-s", "inkmiragian", "-a", key, "-w"]);
    const hex = r.stdout.trim();
    return r.code === 0 && /^[0-9a-f]+$/.test(hex) ? Buffer.from(hex, "hex").toString("utf8") : null;
  }
  async set(key: string, value: string): Promise<void> {
    this.check(key);
    const hex = Buffer.from(value, "utf8").toString("hex");
    const r = await this.exec("security", ["-i"], "add-generic-password -U -s inkmiragian -a " + key + " -w " + hex + "\n");
    if (r.code !== 0) throw new Error("the keychain refused the write");
  }
  async delete(key: string): Promise<void> {
    this.check(key);
    await this.exec("security", ["delete-generic-password", "-s", "inkmiragian", "-a", key]);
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
  " public static void Set(string t,byte[] b){var c=new CRED();c.Type=1;c.TargetName=t;c.BlobSize=b.Length;c.Blob=Marshal.AllocHGlobal(b.Length);Marshal.Copy(b,0,c.Blob,b.Length);c.Persist=2;c.User=\"inkmiragian\";try{if(!CredWriteW(ref c,0))throw new Exception(\"write\");}finally{Marshal.FreeHGlobal(c.Blob);}}",
  " public static string Get(string t){IntPtr p;if(!CredReadW(t,1,0,out p))return \"\";try{var c=(CRED)Marshal.PtrToStructure(p,typeof(CRED));var b=new byte[c.BlobSize];Marshal.Copy(c.Blob,b,0,c.BlobSize);return BitConverter.ToString(b).Replace(\"-\",\"\").ToLower();}finally{CredFree(p);}}",
  " public static void Del(string t){CredDeleteW(t,1,0);}",
  "}",
  "'@",
  "",
].join("\n");

/** Windows Credential Manager through PowerShell and advapi32. The script, with the secret hex-encoded, goes in on stdin. */
export class WindowsCredStore implements SecretStore {
  readonly kind = "keychain" as const;
  constructor(private readonly exec: Exec = execStdin) {}
  private run(script: string) {
    return this.exec("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", "-"], WIN_PRELUDE + script + "\n");
  }
  private target(key: string): string {
    if (!SAFE.test(key)) throw new Error("secret key name is not valid");
    return "inkmiragian:" + key;
  }
  async get(key: string): Promise<string | null> {
    const r = await this.run("[Console]::Out.Write([InkCred]::Get('" + this.target(key) + "'))");
    const hex = r.stdout.trim();
    return r.code === 0 && /^[0-9a-f]+$/.test(hex) ? Buffer.from(hex, "hex").toString("utf8") : null;
  }
  async set(key: string, value: string): Promise<void> {
    const hex = Buffer.from(value, "utf8").toString("hex");
    const r = await this.run(
      "$h='" + hex + "';$b=New-Object byte[] ($h.Length/2);for($i=0;$i -lt $b.Length;$i++){$b[$i]=[Convert]::ToByte($h.Substring(2*$i,2),16)};[InkCred]::Set('" + this.target(key) + "',$b)",
    );
    if (r.code !== 0) throw new Error("the keychain refused the write");
  }
  async delete(key: string): Promise<void> {
    await this.run("[InkCred]::Del('" + this.target(key) + "')");
  }
}

/**
 * INK-R16. Picks the secret store. INKMIRAGIAN_KEYCHAIN: unset or `auto` = the OS keychain (macOS Keychain, Windows
 * Credential Manager, libsecret) after a real round trip, else the 0600 token file in a 0700 directory with ONE stderr
 * notice; `file` (or the old name `off`) = that file without a keychain probe or notice; `keychain` = keychain only,
 * refusing noKeychain when none is usable. Token values are never logged.
 */
export async function openStore(
  dir: string,
  env: NodeJS.ProcessEnv = process.env,
  exec: Exec = execStdin,
  platform: NodeJS.Platform = process.platform,
  say: (line: string) => void = (l) => process.stderr.write(l + "\n"),
): Promise<SecretStore> {
  const mode = env.INKMIRAGIAN_KEYCHAIN;
  const fileDir = join(dir, "secrets");
  if (mode === "file" || mode === "off") return new FileSecretStore(fileDir);
  if (mode !== undefined && mode !== "" && mode !== "auto" && mode !== "keychain") {
    throw new Refusal("usage", "INKMIRAGIAN_KEYCHAIN must be auto, keychain or file.");
  }
  const kc: SecretStore | null =
    platform === "linux" ? new SecretToolStore(exec) : platform === "darwin" ? new MacKeychainStore(exec) : platform === "win32" ? new WindowsCredStore(exec) : null;
  if (kc) {
    try {
      await kc.set("probe", "ok"); // a real round trip: secret-tool exits 1 for both "not found" and "no session"
      const ok = (await kc.get("probe")) === "ok";
      await kc.delete("probe");
      if (ok) return kc;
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
    throw new Refusal("noKeychain", "no OS keychain is available and INKMIRAGIAN_KEYCHAIN is set to keychain, which forbids the token file; " + how + ", or set it to file.");
  }
  say(
    "inkmiragian: no usable OS keychain; tokens are stored in 0600 files under " + fileDir +
      ". Set INKMIRAGIAN_KEYCHAIN to keychain to require the keychain, or to file to use files without this notice.",
  );
  return new FileSecretStore(fileDir);
}
