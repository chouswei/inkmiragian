# inkmiragian

The InkMirage local desk: one agent-first MCP server (stdio) and a thin CLI on the customer's machine that link the
online InkMirage desks (SysMLEdge now, Datumleaf read-only; Endleaf and Copperleaf later) to the customer's own repo.

Model: the live SysMLEdge desk `inkmiragian` is the model source; `sysml-models/models/*.sysml` is its synced copy (stamp `sysml-models/.desk-rev`). Code and tests cite the INK-R and VER ids.
Published on npm: `npx inkmiragian@latest` (MCP config below).

## Use

```
inkmiragian auth login                       # device sign-in: shows a code and URL, you approve in the browser
inkmiragian auth login --with-token --desk sysmledge --face https://<face> [--project <id>]   # legacy desk key on stdin
inkmiragian auth logout [--desk N] | auth status | auth switch [--host H] | auth refresh
inkmiragian desk list | status|diff <desk> <file> | pull <desk> [files...|--all] [--dry-run] [--no-pr] [--base B] [--title T] [--release Name@Letter] | call <desk> <tool> [argsJson]
inkmiragian stamp verify [files...] [--stamp path]   # local only, no key, no network; no file = every file the stamp lists
inkmiragian mcp                              # MCP server over stdio; no listener
inkmiragian atelier view [--session S] [--port N] [--no-open]   # human graph page of one Atelier session; 127.0.0.1 only, GET only, read only (INK-R43)
inkmiragian --help | -h | help [command]     # usage on stdout, exit 0; also after any command: inkmiragian desk pull --help
```

Datumleaf (INK-R39, R40) is a part beside SysMLEdge: `inkmiragian desk call datumleaf cite '{...}'` works with no login and
sends no credential. Read-only: only its 13 public read tools (resolve_part, get_specs, compare_parts, search_by_spec, cite,
list_parameters, get_source, explain_discrepancy, get_history, neighbors, traverse, path, guide) are relayed (INK-R40); `prepare_write`, `submit_write` and unknown tools
refuse `notReadOnly` before any connection. `desk status|diff|pull` on it refuse (`emptyExport`: it has no export or stamp) and write
nothing. Face: https://datumleaf.inkmirage.xyz/mcp (a linked desk named `datumleaf` uses its own face URL; there is no env override).
A Datumleaf argument error (a JSON-RPC invalid params error, a plain-text error reply, or a JSON error such as `invalid_arguments`) comes
back as an `invalidArguments` refusal with the desk's own message, credentials redacted, instead of "unreadable reply" (INK-R42).
Endleaf and Copperleaf stay interface stubs.

Atelier desk for humans (INK-R43 to R47): `inkmiragian atelier view --session <name>` serves a read-only graph of one Atelier session
(rows, links, and references to SysMLEdge desk revs, proposals and Datumleaf parts, with a stale badge when the target has moved) on
127.0.0.1 only; the page is GET only and has no write control. It calls only Atelier `search`, `read`, `traverse` and `changes`, desk
`rev_status` and Datumleaf `resolve_part` and `get_history`. Store your own Atelier key once, from stdin, in the keychain:
`inkmiragian auth login --with-token --desk atelier --adapter atelier --face https://atelier.inkmirage.xyz/mcp`. The key is never a flag,
a URL or browser storage, and never appears in the page or its JSON. Editing, several sessions and live push are later.

MCP config for an agent: `{"command": "inkmiragian", "args": ["mcp"]}`. Seven tools: `desks_list`, `desk_status`,
`desk_diff`, `desk_pull` (the only one that writes to the repo, and only on a new `desk-pull/<rev>` branch plus a PR),
`stamp_verify`, `desk_call` (allowlisted read-only relay), `schematic_digest` (writes only to your local memnet serve, and only with `dryRun: false`). There is no propose, login, token or merge tool.

`desk pull` takes several files (or `--all`) of one desk rev onto one branch `desk-pull/<rev>` and one commit. The stamp
`sysml-models/.desk-rev` is `key: value` lines: `projectId`, `rev`, `desk`, `stampVersion: 2` and one
`file: <repo path> <sha256>` line per applied file (old single-`sha256:` stamps still parse). Re-running on the same rev
is a no-op on its branch; from another branch it refuses with a clear message and writes nothing.

`--all` never pulls `proposals/` files (the desk's staged work). `--title T` sets the PR title (default: the files or release and
the desk rev). `--release Name@Letter` (SysMLEdge 0.13.0) pulls a release: the stamp gets a `release: Name@Letter` line and the
commit and PR name it; older stamps without the line still parse. When the desk export carries a sharing ticket file
(`.sysmledge/desk-access.json`), the pull writes it to disk after the commit and never stages it, so the credential stays out
of git and the PR (keep `.sysmledge/` in `.gitignore`); its text is never printed. CI can require a release with the `release:` input of `stamp-verify/` or `scripts/check-desk-release.mjs Name@Letter`.
A failed pull returns you to your branch, removes the files it wrote and deletes its local branch (unless it already pushed).
Other guards: desk URLs must be https (plain http only for localhost, 127.0.0.1, `[::1]`); `desk_call` checks the allowlist
before it connects; a desk rev with odd characters is refused; the desk's `temporarily_unavailable` is retried with backoff
(0.5 s, 1.5 s, 4 s); git and gh error text is scrubbed of tokens; paths go to git as literal pathspecs.

`desk_pull` uses your own `git` and `gh`. The PR is the human gate; inkmiragian never merges, never pushes the default
branch and never forces. Nothing about your repo (URL, branch, git credentials) is sent to a desk.

Tokens live in the OS keychain: macOS Keychain, Windows Credential Manager, or Linux Secret Service via `secret-tool`. When no
usable keychain exists (for example a headless Linux box) inkmiragian falls back to a 0600 file in a 0700 directory
(`~/.config/inkmiragian/secrets`) and prints one stderr notice saying so. `INKMIRAGIAN_KEYCHAIN` overrides: unset or `auto` =
keychain, else the file; `keychain` = keychain only, refuse `noKeychain` if none; `file` (old name `off`) = always the file, no
notice. Datumleaf needs no token, so `desk call datumleaf ...` works with no keychain and no login. No tool or CLI output prints a token.

CI: `docs/examples/desk-stamp-check.yml` and the composite Action `stamp-verify/` (needs no secret). The account
service it signs in to is live at account.inkmirage.xyz: `docs/ACCOUNT-API.md`.

`npm run lint` (tsc) and `npm test` (node:test, fake desk, stub account, loopback fake face, real git with a local bare
remote). Credit for the ported core: `NOTICE.md`.

## Schematic digest

```
inkmiragian schematic digest board.sch --doc myboard                      # dry run: counts, warnings, sha256
inkmiragian schematic digest board.sch --doc myboard --write --session S  # write to memnet serve on 127.0.0.1:18765
```

Reads an Autodesk Fusion / Eagle 6+ schematic into a circuit graph: `SchDoc`, `SchSheet`, `SchPart`, `SchGate`,
`SchPin`, `SchNet`, `SchSeg`, `SchLabel` nodes joined by `hasSheet`, `sheetOf`, `gateOf`, `pinOf`, `pinGate`,
`pinOnNet`, `segOf`, `segOnSheet`, `segPin`, `labelOf` and `labelOnSheet` edges. No positions or wires are stored.
Buses, attributes other than value, plain texts, frames, modules and variants are counted in `warnings`.

Before a write, run `memnet serve` and open a session whose SCHEMA map declares the eight labels; a session that
lacks one is refused with the lines to use. The tool never opens or closes a session and sends no credential.
Nodes carry the document name as `src`; edges carry it as `srcDoc`, because MemNet keeps `src` on an edge for its
start node.

Writing the same schematic again leaves the same graph. The file's sha256 is kept on `SchDoc`; an unchanged file
writes nothing (`noop: true`). A changed file updates nodes, adds only missing edges and flags what is gone with
`stale=true`, without deleting it. `--prune` (`prune: true`) deletes this document's stale items. Deleting a stale
node also removes any edge you added to it by hand. Properties you add yourself are never changed or removed. A
property that becomes empty in the schematic is stored as one space, because MemNet ignores an empty `SET`. In the
result, `stale` is the number of items of this document that are flagged after the write.
