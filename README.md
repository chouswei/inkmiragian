# inkmiragian

The InkMirage local desk: one agent-first MCP server (stdio) and a thin CLI on the customer's machine that link the
online InkMirage desks (SysMLEdge now; Endleaf and Copperleaf later) to the customer's own repo.

Source of truth: `sysml-models/models/*.sysml` (INK-R01 to INK-R36, VER-01 to VER-15). Code and tests cite the ids.
Not published: `package.json` is `private: true` until exam G passes and the owner asks for a release.

## Use

```
inkmiragian auth login                       # device sign-in: shows a code and URL, you approve in the browser
inkmiragian auth login --with-token --desk sysmledge --face https://<face> [--project <id>]   # legacy desk key on stdin
inkmiragian desk list | status|diff <desk> <file> | pull <desk> <file> [--dry-run] | call <desk> <tool> [argsJson]
inkmiragian stamp verify sysml-models/models/Root.sysml   # local only, no key, no network
inkmiragian mcp                              # MCP server over stdio; no listener
```

MCP config for an agent: `{"command": "inkmiragian", "args": ["mcp"]}`. Six tools: `desks_list`, `desk_status`,
`desk_diff`, `desk_pull` (the only one that writes, and only on a new `desk-pull/<rev>` branch plus a PR),
`stamp_verify`, `desk_call` (allowlisted read-only relay). There is no propose, login, token or merge tool.

`desk_pull` uses your own `git` and `gh`. The PR is the human gate; inkmiragian never merges, never pushes the default
branch and never forces. Nothing about your repo (URL, branch, git credentials) is sent to a desk.

Tokens live in the OS keychain (Linux Secret Service via `secret-tool`) or a 0600 file in a 0700 directory
(`~/.config/inkmiragian/secrets`); macOS and Windows use the file in v1. No tool or CLI output prints a token.

CI: `docs/examples/desk-stamp-check.yml` and the composite Action `stamp-verify/` (needs no secret). The account
service it signs in to is a separate, unbuilt dependency: `docs/ACCOUNT-API.md`.

`npm run lint` (tsc) and `npm test` (node:test, fake desk, stub account, loopback fake face, real git with a local bare
remote). Credit for the ported core: `NOTICE.md`.
