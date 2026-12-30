# systemiragian

The SysteMirage local desk, formerly inkmiragian: one agent-first MCP server (stdio) and a thin CLI on the customer's machine that link the
online SysteMirage desks (SysMLEdge now, Datumleaf read-only; Endleaf and Copperleaf later) to the customer's own repo.

Model: the live SysMLEdge desk `inkmiragian` is the model source; `sysml-models/models/*.sysml` is its synced copy (stamp `sysml-models/.desk-rev`). Code and tests cite the INK-R and VER ids.
Published on npm from 0.5.0: `npx systemiragian@latest` (MCP config below).

## Renamed from inkmiragian

The package, the command and the MCP server are now `systemiragian` (release tag `systemiragian-v0.5.0`). Every 0.x release
keeps the old names working, each with one warning on stderr per process (INK-R113, INK-R116, INK-R118, INK-R120, INK-R126):

- The command `inkmiragian` is a deprecated alias of `systemiragian`. On Windows, npm's command shims start the same file
  without the alias name, so the alias warning is not printed there.
- `INKMIRAGIAN_CONFIG_DIR`, `INKMIRAGIAN_KEYCHAIN` and `INKMIRAGIAN_ATELIER_SESSION` are read when the matching
  `SYSTEMIRAGIAN_` variable is unset or empty.
- An existing `~/.config/inkmiragian` directory (or the one under `XDG_CONFIG_HOME`) is used in place while there is no
  `systemiragian` directory. Nothing is moved or deleted.
- A credential in the old keychain entry is still read; new writes use `systemiragian`, and logout removes both.

Both packages provide the command `inkmiragian`, so with a global install remove the old one first:
`npm uninstall -g inkmiragian`, then `npm install -g systemiragian`. Unchanged: the SysMLEdge desk id `inkmiragian`, the
sign-in client id, the Atelier `botName`, the `inkmiragian-graph-view/1` format and the `inkmirage.xyz` service hosts.

## Use

```
systemiragian auth login                       # device sign-in: shows a code and URL, you approve in the browser
systemiragian auth login --with-token --desk sysmledge --face https://<face> [--project <id>]   # legacy desk key on stdin
systemiragian auth logout [--desk N] | auth status | auth switch [--host H] | auth refresh
systemiragian mechanism digest <file.sc> --doc D [--write]   # SolidCraft mechanism into your MemNet graph (INK-R78), see below
systemiragian circuit digest <project> --doc D [--write]       # PCBCraft circuit into your MemNet graph (INK-R86), see below
systemiragian desk list | status|diff <desk> <file> | pull <desk> [files...|--all] [--dry-run] [--no-pr] [--base B] [--title T] [--release Name@Letter] | call <desk> <tool> [argsJson]
systemiragian stamp verify [files...] [--stamp path]   # local only, no key, no network; no file = every file the stamp lists
systemiragian mcp                              # MCP server over stdio; no listener
systemiragian view [desk] [--view V] [--from NODE] [--depth N] [--format html|text|json] [--output F | --serve]   # read-only view of your desk model, see Graph view
systemiragian atelier view [--session S] [--port N] [--no-open] [--ticket-stdin]   # human graph and score page of one Atelier session; 127.0.0.1 only, GET only, read only (INK-R43, INK-R59)
systemiragian --help | -h | help [command]     # usage on stdout, exit 0; also after any command: systemiragian desk pull --help
```

Datumleaf (INK-R39, R40) is a part beside SysMLEdge: `systemiragian desk call datumleaf cite '{...}'` works with no login and
sends no credential. Read-only: only its 13 public read tools (resolve_part, get_specs, compare_parts, search_by_spec, cite,
list_parameters, get_source, explain_discrepancy, get_history, neighbors, traverse, path, guide) are relayed (INK-R40); `prepare_write`, `submit_write` and unknown tools
refuse `notReadOnly` before any connection. `desk status|diff|pull` on it refuse (`emptyExport`: it has no export or stamp) and write
nothing. Face: https://datumleaf.inkmirage.xyz/mcp (a linked desk named `datumleaf` uses its own face URL; there is no env override).
A Datumleaf argument error (a JSON-RPC invalid params error, a plain-text error reply, or a JSON error such as `invalid_arguments`) comes
back as an `invalidArguments` refusal with the desk's own message, credentials redacted, instead of "unreadable reply" (INK-R42).
The Endleaf and Copperleaf desk adapters stay interface stubs; `circuit digest` has its own Copperleaf link (below).

Atelier desk for humans (INK-R43 to R47): `systemiragian atelier view --session <name>` serves a read-only graph of one Atelier session
(rows, links, and references to SysMLEdge desk revs, proposals and Datumleaf parts, with a stale badge when the target has moved) on
127.0.0.1 only; the page is GET only and has no write control. It calls only Atelier `changes` and `read`, desk `rev_status` and
Datumleaf `resolve_part` and `get_history`. It needs two credentials: your own Atelier key and a read-only Atelier UserTicket for the
session (the session named `shared` takes the key alone). Store each once, from stdin, in the keychain:
`systemiragian auth login --with-token --desk atelier --adapter atelier --face https://atelier.inkmirage.xyz/mcp` for the key, and the
same command with `--desk atelier-ticket` for the ticket; or pipe the ticket to `atelier view --ticket-stdin`. Neither is ever a flag
value, a URL or browser storage, and neither appears in the page, its JSON or an error. Editing, several sessions and live push are later.

The pages refresh by GET polling and pause while the tab is hidden. The local server lists the session with `changes` (100 per page),
remembers the last revision and the rows it has read, and reads only rows it does not have yet. A safety cap (2000 rows, 100 pages)
marks the view partial with the reason. When Atelier refuses, the page shows the code and next action: polling stops on `denied`,
`access_ended` and `ticket_expired`, and backs off on `rate_limited` and `unavailable`. Restart the command after fixing a credential.

Score mode (INK-R59 to R65) is the same server's `/score` page (the CLI prints it as `scoreUrl`): each symphony of the session
rebuilt from its rows as a score (movements as measures, a staff per role and part, note states, boundaries, progress counts),
solo jobs as one line each, a "Needs you" line, and any row it cannot place listed as unplaced with the reason. A `playing` note
is inferred from the current movement and labelled so. The page refreshes by GET polling of `/api/score`.

On both pages each item is one short line, and the whole row text opens on demand (INK-R70, INK-R76). The score reads
`awaiting merge` while the close row is pending and `closed` only once it records a merge or close (INK-R72), and fits phone and
desktop widths without scrolling sideways (INK-R73). The graph is grouped by movement, draws depends-on edges in red and shows
the chosen node in an inspector (INK-R75 to R77).

MCP config for an agent, under the server key `systemiragian`: `{"command": "systemiragian", "args": ["mcp"]}`. Eleven tools: `report_feedback` (see [Feedback](#feedback)), `desks_list`, `desk_status`,
`desk_diff`, `desk_pull` (the only one that writes to the repo, and only on a new `desk-pull/<rev>` branch plus a PR),
`stamp_verify`, `desk_call` (allowlisted read-only relay), `schematic_digest` (writes only to your local memnet serve, and only with `dryRun: false`), `mechanism_digest` (see [Mechanism digest](#mechanism-digest)), `circuit_digest` (see [Circuit digest](#circuit-digest)), `graph_view` (read only, see [Graph view](#graph-view)).
There is no propose, login, token, save or merge tool; the only online desk writes are the proposals `mechanism_digest` and
`circuit_digest` can stage (INK-R12, INK-R85, INK-R94).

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

`desk_pull` uses your own `git` and `gh`. The PR is the human gate; systemiragian never merges, never pushes the default
branch and never forces. Nothing about your repo (URL, branch, git credentials) is sent to a desk.

Tokens live in the OS keychain: macOS Keychain, Windows Credential Manager, or Linux Secret Service via `secret-tool`. When no
usable keychain exists (for example a headless Linux box) systemiragian falls back to a 0600 file in a 0700 directory
(`~/.config/systemiragian/secrets`) and prints one stderr notice saying so. `SYSTEMIRAGIAN_KEYCHAIN` overrides: unset or `auto` =
keychain, else the file; `keychain` = keychain only, refuse `noKeychain` if none; `file` (old name `off`) = always the file, no
notice. Datumleaf needs no token, so `desk call datumleaf ...` works with no keychain and no login. No tool or CLI output prints a token.

CI: `docs/examples/desk-stamp-check.yml` and the composite Action `stamp-verify/` (needs no secret). The account
service it signs in to is live at account.inkmirage.xyz: `docs/ACCOUNT-API.md`.

`npm run lint` (tsc) and `npm test` (node:test, fake desk, stub account, loopback fake face, real git with a local bare
remote). Credit for the ported core: `NOTICE.md`.

## Feedback

`report_feedback` (MCP) and `systemiragian feedback "<sentence>"` (or the sentence on stdin) send one sentence about
systemiragian, at most 280 characters (longer text is cut). Keys, tokens, desk tickets, Authorization values, URL
credentials and your stored credentials are replaced by `[redacted]` first, but do not put secrets in it. It needs
`systemiragian auth login` and `SYSTEMIRAGIAN_FEEDBACK_URL`, the full https URL of the feedback endpoint (plain http
only for loopback). There is no default, so while it is unset nothing is sent. The reply is one line.

## Graph view

`systemiragian view [desk]` and the MCP tool `graph_view` show your desk's working graph (nodes and edges), not SysML text
(INK-R101 to INK-R110). Run it where the pulled repo is (`--root` to point elsewhere): the stamp
`sysml-models/.desk-rev` must be there, list its files, and every listed file must still match it.

```
systemiragian view [desk] [--view overview|neighbourhood|traversal|outline] [--from NODE] [--depth N]
                 [--node-kind K]... [--edge-kind K]... [--format html|text|json] [--output F | --serve [--port N] [--no-open]]
                 [--source desk|memnet] [--memnet-session ID] [--memnet-endpoint URL] [--current] [--root DIR]
```

- Views: `overview` (everything read; the default), `neighbourhood` (what is within `--depth` of `--from`, either direction;
  the default when `--from` is given), `traversal` (paths followed from `--from` along edges) and `outline` (by
  containment). Depth defaults to 1. Node ids are qualified names, as the overview and outline list them. A kind filter
  keeps an edge only when both its ends are shown.
- Output goes to standard output, or to a new file with `--output` (an existing file is never overwritten). The default
  format is a self-contained HTML page with inline SVG; `--serve` serves that page from a local server on 127.0.0.1
  (GET only). `json` is the `inkmiragian-graph-view/1` format with fixed field names and order.
- Every output shows the desk project, the desk revision of the graph and the stamp revision, marks a MemNet source, and
  says when the graph was cut. One desk read returns at most 150 rows (nodes and edges together) and a chosen node is
  read to depth 5 at most.
- If the desk has moved past the stamp the view refuses (`deskRevMoved`); pull again, or pass `--current`.
- `graph_view` takes the same inputs under the names `rootDirectory`, `desk`, `source`, `memnetSession`,
  `memnetEndpoint`, `viewKind`, `fromNode`, `depth`, `nodeKinds`, `edgeKinds`, `outputFormat` and `currentRevision`, and
  returns the content. It writes no file and is annotated read-only.

The view is read only: it calls only the desk reads `gql` and `pin_map`, or MemNet `gql-read`. To change the model, stage
a proposal on the desk and have a human Save it; the view is not an editing path.

Offline, use `--source memnet --memnet-session <id>` against a MemNet on the same machine or tailnet. The session must
hold the desk graph under the desk's MemNet labels and record which desk project and revision it is, as one node
`(:DSK {projectId, rev})`; without that record the view refuses (`graphRevUnknown`). systemiragian does not write that
record or that graph. The graph is never rebuilt from the pulled SysML text.

Other refusals: `stampMissing`, `legacyStamp`, `stalePull`, `graphSourceMissing`, `memnetUnavailable`, `viewOutputExists`,
and, with CLI exit 2, `unsupportedView`, `nodeNotFound` and `unknownKindFilter`.

Design reference: [Spec42](https://github.com/elan8/spec42) (MIT, Elan8), for the view kinds and the one-engine shape. No
Spec42 code is included.

## Schematic digest

```
npx --no schematic-digest memnet up                                       # once: your own memnet serve on 127.0.0.1
systemiragian schematic digest board.sch --doc myboard                      # dry run: counts, warnings, sha256
systemiragian schematic digest board.sch --doc myboard --write              # write the circuit graph
```

`schematic_digest` is a thin call to the [schematic-digest](https://github.com/chouswei/schematic-digest) package,
which reads an Autodesk Fusion / Eagle 6+ schematic into a MemNet circuit graph (no geometry). Its input, result and
refusals are passed through unchanged; see its README for the graph schema, re-import and `--prune` behaviour, the row
cap and the stored sessions. A write goes only to the local serve that `schematic-digest memnet up` started (it needs
memnet 0.23.x installed). systemiragian starts and stops no serve and keeps no session file.

The dependency is the npm package schematic-digest, version range ^0.1.0.

## Mechanism digest

```
systemiragian mechanism digest robot.sc --doc myrobot                        # dry run (default): counts, hashes, DoF, mass, warnings
systemiragian mechanism digest robot.sc --doc myrobot --write                # write to your local memnet serve on 127.0.0.1:18765
systemiragian mechanism digest robot.sc --doc myrobot --write --endpoint https://<host>.<tailnet>.ts.net/
systemiragian mechanism digest robot.sc --doc myrobot --write --stage --project <id>   # also stage a Solidleaf proposal
```

`mechanism_digest` and the command share one core (INK-R78 to INK-R85). It runs next to SolidCraft, on Windows, macOS or
Linux, and writes a CAD-independent graph into your own MemNet: parts, occurrences, bodies with mass properties, joints
with solved axes and limits, degrees of freedom, user parameters and BOM data. No geometry and no CAD file leaves your
computer. Every node key starts with `--doc`. Other flags: `--session S`, `--prune` (delete stale items; default is to
flag them), `--cross-check-urdf` (compare joint names with a temporary URDF export; warnings only).

- **SolidCraft (INK-R79).** Only tested versions are accepted: CLI `0.77.0` and file format `solidcraft/107`; anything else
  is refused before any write. `solidcraft-cli` is found through `SOLIDCRAFT_CLI`, then `PATH`, then the usual install
  places, and is started headless with an argument array, no shell.
- **Re-import (INK-R80).** An unchanged file (same source sha256 and graph hash) writes nothing.
- **Remote MemNet (INK-R83).** `--endpoint` takes a MemNet gateway: http on loopback, or https on a tailnet host
  (`*.ts.net` or a Tailscale address) with a stored credential, token on stdin:
  `systemiragian auth login --with-token --desk memnet --adapter memnet --face https://<host>.<tailnet>.ts.net/`.
  Unauthenticated and public endpoints are refused.
- **Solidleaf (INK-R84, INK-R85).** `--stage` sends a proposal with your own desk key
  (`auth login --with-token --desk solidleaf --adapter solidleaf --face <url> --project <id>`). Nothing is saved,
  committed or merged: a human saves on the desk. Solidleaf is not deployed yet, so the two calls used
  (`rev_status`, `stage_digest_proposal`) are tested against a stub only and may change.

## Circuit digest

```
systemiragian circuit digest <project> --doc myboard                                   # dry run (default): counts, findings, hashes
systemiragian circuit digest <project> --doc myboard --write                           # write to your local memnet serve
systemiragian circuit digest <project> --doc myboard --write --stage --project <id>    # also stage a Copperleaf proposal
systemiragian circuit digest <project> --doc myboard --operation readBack --write --project <id>
```

`circuit_digest` and the command share one core (INK-R86 to INK-R96). `<project>` is a native PCBCraft project folder, its
`project.json` or a packed `.pc` archive with at most one board. It runs next to PCBCraft on your own computer and writes
sheets, parts, pins, nets, the board, placements and BOM lines into your own MemNet, so agents can traverse the circuit
without your files. Every node key starts with `--doc`. Nothing runs unless asked; there is no file watcher.

- **PCBCraft only (INK-R87, INK-R88).** Tested: `pcbcraft-cli 0.4.0`, project formats `pcbcraft-project/68` to `/76` and
  `/78` to `/87`, netlists `pcbcraft-netlist/1` and `/2`; anything else is refused before any write. The CLI is found
  through `PCBCRAFT_CLI`, then `PATH`, then the usual install places. KiCad, EasyEDA and other files are refused: import
  them into PCBCraft yourself first (`pcbcraft-cli import-kicad` or `import-easyeda`).
- **Graph and renders (INK-R89 to INK-R91).** `--include-renders` adds a 3D PNG, `--include-step` a STEP file. A render
  too large for one MemNet line is left out and reported as `missingArtifact`. `--endpoint` and `--prune` follow the
  rules of the mechanism digest above.
- **Copperleaf (INK-R92 to INK-R94).** `--operation readBack` stages what changed since the last saved circuit, with
  mismatches such as board-only edits. Proposals only, with your own desk key
  (`auth login --with-token --desk copperleaf --adapter copperleaf --face <url> --project <id>`). The link is MCP over
  HTTPS on the public web to the `--face` URL you give (no default host), with that key as the Bearer credential
  (INK-R127); plain http is accepted for loopback only (INK-R22). Copperleaf is not
  deployed yet, so the calls used (`rev_status`, `read_circuit_digest`, `read_circuit_proposal`,
  `stage_digest_proposal`) are tested against a stub only and may change.
- **Update PCB (INK-R95).** `previewForwardUpdate` stages PCBCraft's own preview; `applyForwardUpdate` applies it only
  after a human saved exactly that proposal, in the same session. Use the MCP server for both: the command's preview
  session ends with the command.
- **Fabrication (INK-R96).** Every result is `notAssessed`. `--export-fabrication <dir>` writes Gerber and drill files into
  a new directory for your review. Nothing is uploaded.
