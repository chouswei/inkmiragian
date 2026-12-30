/**
 * INK-R83: where mechanism_digest may write and how. Two targets: the local `memnet serve` on 127.0.0.1 (length
 * prefixed JSON, no credential), or a MemNet gateway over HTTP: plain http on loopback, or https on a tailnet host
 * with a Bearer credential from the KeyStore. Anything else is refused before any connection. No error text carries
 * the credential, a session id or the server's own words.
 */
import { connect } from "node:net";
import { Refusal } from "../errors.js";

export const DEFAULT_SERVE_PORT = 18765;
const MAX_REPLY = 8 * 1024 * 1024;
const TIMEOUT_MS = 60_000;

export interface Reply {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export interface Transport {
  /** Names the target without any secret; the kept session is filed under it. */
  readonly target: string;
  send(args: string[], stdin: string): Promise<Reply>;
}

export type FetchImpl = typeof fetch;

export interface TransportDeps {
  /** The credential kept for this origin, or null. It never comes from a tool input. */
  credential(origin: string): Promise<string | null>;
  fetch?: FetchImpl;
  /** Port of the local memnet serve; tests use their own. */
  servePort?: number;
}

const unavailable = (why: string): Refusal => new Refusal("memnetUnavailable", `MemNet ${why}`);
const reply = (r: Record<string, unknown>): Reply => ({ exitCode: Number(r["exit_code"]), stdout: String(r["stdout"] ?? ""), stderr: String(r["stderr"] ?? "") });

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** Tailscale's address ranges (100.64.0.0/10, fd7a:115c:a1e0::/48) and MagicDNS names. */
export function isTailnetHost(host: string): boolean {
  const v4 = /^100\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(host);
  if (v4) return Number(v4[1]) >= 64 && Number(v4[1]) <= 127;
  return host.startsWith("[fd7a:115c:a1e0:") || /^([a-z0-9-]+\.)+ts\.net$/.test(host);
}

function serveTransport(port: number): Transport {
  return {
    target: `serve:${port}`,
    send(args, stdin) {
      const body = Buffer.from(JSON.stringify({ args, stdin }), "utf8");
      const head = Buffer.alloc(4);
      head.writeUInt32BE(body.length);
      return new Promise((resolve, reject) => {
        const socket = connect({ host: "127.0.0.1", port });
        let got = Buffer.alloc(0);
        const fail = (why: string): void => {
          socket.destroy();
          reject(unavailable(`serve on the loopback port ${why}`));
        };
        socket.setTimeout(TIMEOUT_MS, () => fail("did not answer in time"));
        socket.on("error", () => fail("is not reachable"));
        socket.on("close", () => fail("closed the connection early"));
        socket.on("connect", () => socket.write(Buffer.concat([head, body])));
        socket.on("data", (d: Buffer) => {
          got = Buffer.concat([got, d]);
          if (got.length < 4) return;
          const want = got.readUInt32BE(0);
          if (want > MAX_REPLY) return fail("sent an over-large reply");
          if (got.length < 4 + want) return;
          try {
            resolve(reply(JSON.parse(got.subarray(4, 4 + want).toString("utf8")) as Record<string, unknown>));
            socket.destroy();
          } catch {
            fail("sent a reply that is not JSON");
          }
        });
      });
    },
  };
}

function gatewayTransport(url: URL, bearer: string | null, fetchImpl: FetchImpl): Transport {
  return {
    target: url.href,
    async send(args, stdin) {
      let r: Response;
      try {
        r = await fetchImpl(url, {
          method: "POST",
          headers: { "content-type": "application/json", ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) },
          body: JSON.stringify({ args, stdin }),
          redirect: "error", // the credential never follows a redirect
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
      } catch {
        throw unavailable("gateway is not reachable");
      }
      if (r.status === 401) throw new Refusal("unauthenticatedEndpoint", "the MemNet gateway did not accept the credential");
      let body: Record<string, unknown>;
      try {
        body = (await r.json()) as Record<string, unknown>;
      } catch {
        throw unavailable(`gateway sent no JSON (status ${r.status})`);
      }
      // A session the gateway does not know, or one of another user: the same as a session that is gone.
      if (r.status === 403 && JSON.stringify(body).includes("gateway_forbidden_session")) return { exitCode: 2, stdout: "", stderr: "@ERR: session_not_found|" };
      if (r.status !== 200) throw unavailable(`gateway refused the request (status ${r.status})`);
      return reply(body);
    },
  };
}

/** INK-R83: picks and guards the target. Without `endpointUrl` it is the local serve. */
export async function openTransport(endpointUrl: string | undefined, deps: TransportDeps): Promise<Transport> {
  if (endpointUrl === undefined) return serveTransport(deps.servePort ?? DEFAULT_SERVE_PORT);
  let url: URL;
  try {
    url = new URL(endpointUrl);
  } catch {
    throw new Refusal("usage", "memnetEndpoint is not a valid URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Refusal("usage", "memnetEndpoint is an http or https URL; leave it out for the local memnet serve");
  if (url.username || url.password) throw new Refusal("insecureUrl", "memnetEndpoint must not carry a user name or password");
  if (url.search || url.hash) throw new Refusal("insecureUrl", "memnetEndpoint must not carry a query or fragment");
  const local = LOOPBACK.has(url.hostname);
  if (!local && !isTailnetHost(url.hostname)) throw new Refusal("nonTailnetRemoteHost", "MemNet is written only on this computer or on a tailnet host");
  if (!local && url.protocol !== "https:") throw new Refusal("unauthenticatedEndpoint", "a tailnet MemNet endpoint needs https and a stored credential");
  if (url.pathname === "/") url.pathname = "/gateway";
  const bearer = await deps.credential(url.origin);
  if (!local && !bearer) {
    throw new Refusal("unauthenticatedEndpoint", `no credential is stored for ${url.origin}; store it with: systemiragian auth login --with-token --desk memnet --adapter memnet --face ${url.href} (token on stdin)`);
  }
  return gatewayTransport(url, bearer, deps.fetch ?? fetch);
}
