# Changelog

## Unreleased

Traces to the SysMLEdge desk inkmiragian@64ab0f56 (issue #49).

- The Copperleaf link of `circuit_digest` is the public-web HTTPS link: MCP over HTTPS to the Copperleaf URL you configure, with your own Copperleaf desk key as the Bearer credential (INK-R127, VER-92). Plain http stays limited to loopback (INK-R22).
- Fixed: a Copperleaf reply or error that repeats your desk key, literally, JSON-escaped (`\uXXXX` included, also in nested JSON text) or URL-encoded (`+` for a space included), is redacted before it reaches a result, a proposal or MemNet, and a reply that cannot be parsed is reported without quoting it, so no part of the key shows (INK-R127, VER-92).

Traces to the SysMLEdge desk inkmiragian@40b9973b (issue #15).

- New `report_feedback` MCP tool and `systemiragian feedback` command (INK-R128 to INK-R138, VER-93 to VER-102, #15): one sentence of at most 280 characters, with keys, tokens and credentials redacted, sent with your account sign-in to the feedback server set in `SYSTEMIRAGIAN_FEEDBACK_URL`. There is no default URL. Only the npm package side is built; the feedback server and the account service product entry are not part of this change.

## 0.5.1

Traces to the SysMLEdge desk inkmiragian@e67d6aa4 (exported in #52, merged as 7a0c83a).

- Fixed: `npx systemiragian` runs the `systemiragian` command and no longer prints the deprecation notice. The `inkmiragian` alias still prints that notice once (INK-R112, INK-R113).

## 0.5.0

Renamed to **SysteMirage**: the package, command and MCP server inkmiragian are now `systemiragian` (release tag
`systemiragian-v0.5.0`; INK-R111 to INK-R126). Every 0.x release before 1.0.0 keeps the `inkmiragian` command alias and
the fallbacks for the `INKMIRAGIAN_` environment variables, the `inkmiragian` configuration directory and the
`inkmiragian` keychain entries, each with one warning on stderr. The final `inkmiragian` 0.5.0 npm package only forwards
to `systemiragian`. The SysMLEdge desk id, client id, `botName`, graph view format and service hosts are unchanged.

Traces to the SysMLEdge desk inkmiragian@e67d6aa4 (exported in #52, merged as 7a0c83a).

- New read-only `systemiragian view` command and `graph_view` MCP tool (INK-R101 to INK-R110, #48). They draw a desk's working graph: overview, neighbourhood, traversal and outline, with filters by node and edge kind. Offline viewing reads the user's local MemNet.
- `schematic_digest` uses schematic-digest 0.2.0. Segment and label nodes are keyed by content, not by file position, so inserting a segment before an edited one no longer moves that hand edit to the new segment. A hand edit whose key no longer matches exactly one node is reported stale.

- New `mechanism_digest` MCP tool and `inkmiragian mechanism digest <file>` command (INK-R78 to INK-R85, VER-48 to VER-54, #41). They read a local SolidCraft assembly through headless solidcraft-cli, for tested versions only, into a CAD-independent MemNet mechanism graph: parts, occurrences, joints, degrees of freedom, mass properties and BOM data. A dry run is the default. With staging requested, a proposal is staged on the user's Solidleaf desk, and Save stays with a human.
- New `circuit_digest` MCP tool (the ninth tool) and `inkmiragian circuit digest <file>` command for PCBCraft (INK-R86 to INK-R96, VER-55 to VER-62, #44). They read a native PCBCraft project through headless pcbcraft-cli in read-only mode, for tested versions only, into the user's MemNet. Read-back compares the schematic netlist, the board netlist and the BOM with the last human-saved circuit on Copperleaf and stages one proposal. Board-only edits and out_of_sync states are flagged. Update PCB is desk-gated: preview, then a human Save on Copperleaf, then apply. The existing schematic_digest readers are unchanged.
- Solidleaf refusal fixes for `mechanism_digest` (INK-R97, INK-R98, INK-R100, VER-63 to VER-65, #45):
  - An unmapped Solidleaf refusal now shows the server's code and its reason, with credentials removed.
  - A run that requests staging now stages on Solidleaf before writing MemNet, so a refusal leaves MemNet unchanged.
  - If MemNet fails after Solidleaf accepts, the error names the staged proposal id.
  - Proposals now send `digestSchemaVersion` "1" explicitly.

Known gaps carried from #44 and #45 are listed in those PR bodies.

## 0.4.2

Traces to the SysMLEdge desk inkmiragian@479f7424 (exported in #36).

- Polish for the score and graph pages of `inkmiragian atelier view` (INK-R70 to INK-R77, INK-R60, VER-41 to VER-47, #37).
- The header shows the correct movement count, for example "Movement 2 of 3".
- A pending close reads "awaiting merge" until it is merged or closed.
- Notes, marks and Needs-you items show one short line each.
- The pages no longer scroll sideways on desktop or phone.
- The Score/Graph and symphony/solo switches are pill controls.
- The graph is laid out in two dimensions and grouped by movement, with depends-on edges in red.

## 0.4.1

Traces to the SysMLEdge desk inkmiragian@d445086b (exported in #33).

- Fixes to `inkmiragian atelier view` (INK-R46, INK-R66 to INK-R69, VER-36 to VER-40, #34), for the graph and score pages.
- Your own sessions now open: the view sends a read-only Atelier UserTicket with your key (the session `shared` takes the
  key alone). Store the ticket once, from stdin, in the keychain:
  `inkmiragian auth login --with-token --desk atelier-ticket --adapter atelier --face https://atelier.inkmirage.xyz/mcp`,
  or pipe it to `atelier view --ticket-stdin`. A ticket is never a flag value, and it is scrubbed from errors, pages and JSON.
- The graph view pages through the whole session. A safety cap (2000 rows, 100 pages) marks the view partial, with the reason.
- Both pages refresh incrementally, reading only rows the local server does not have yet, and pause while the tab is hidden.
  The graph page now refreshes by itself; desk revs and Datumleaf part history are re-checked at most every 5 minutes.
- When Atelier refuses, the page shows the code and next action. Polling stops on `denied`, `access_ended` and
  `ticket_expired`, and backs off on `rate_limited` and `unavailable`.
- Tombstoned rows are hidden.
- The view now calls only Atelier `changes` and `read`, and `atelier view` refuses unknown flags.

## 0.4.0

Traces to the SysMLEdge desk inkmiragian@a49eecad (exported in #26).

- New `score` mode for `inkmiragian atelier view` (INK-R59 to INK-R65, VER-27 to VER-35, #28): the `/score` page
  draws each symphony of one Atelier session as a score, with movements as measures and a staff per role and part.
  A part in the current movement with no done or blocker yet appears as `playing`, labelled as inferred. Read-only
  and loopback-only (127.0.0.1), GET only, refreshed by polling.
- Documentation: the live desk is the model source, and model export PRs carry no changelog line (#27).

## 0.3.0

Traces to the SysMLEdge desk inkmiragian@0832f8da.

- New MCP tool `schematic_digest` and CLI `inkmiragian schematic digest <file> --doc D`: reads an Eagle 6 or newer /
  Fusion `.sch` into a MemNet circuit graph (8 node labels, 11 edge types, no geometry). The default is a dry run;
  `--write` sends the graph to the local memnet serve on 127.0.0.1.
- Writing a schematic again is idempotent: no duplicate nodes or edges, an unchanged file is a no-op, removed items
  are flagged `stale=true` and deleted only with `prune`, and hand-added properties are kept.
- New refusal codes: `notXml`, `sessionRequired`, `schemaMissing`, `memnetUnavailable`, `nonLoopbackHost`,
  `graphExceedsCap`, `memnetNotFound`, `memnetNotRunning`.
- `schematic_digest` is a thin call to the [schematic-digest](https://github.com/chouswei/schematic-digest) package
  (INK-R58), which now holds the parser, the graph writer, the local memnet serve and the stored sessions. A write
  needs `schematic-digest memnet up`; a session is no longer required, the result carries `rowCap`, and inkmiragian
  has no `memnet` commands of its own. Traces to inkmiragian@e069a7da.

## 0.2.0

Traces to the SysMLEdge desk inkmiragian@12384046 (pulled in #16).

- INK-R40: `desk call datumleaf` relays 13 public read tools; `neighbors`, `traverse`, `path` and `guide` are added. Writes and unknown tools still refuse `notReadOnly` before any connection (VER-16).
- INK-R42: Datumleaf argument errors (JSON-RPC -32602, a plain-text isError reply, or a JSON `invalid_arguments` style error) surface as the new `invalidArguments` refusal with the desk's message, credentials redacted, instead of "unreadable reply" (VER-18).
- INK-R43 to R47, INK-R32: new `inkmiragian atelier view [--session S] [--port N] [--no-open]`, a loopback-only (127.0.0.1), GET-only, read-only graph page of one Atelier session with stale flags for moved desk revs and Datumleaf seqs. It uses only Atelier search, read, traverse and changes with the Atelier key from the keychain. The one listener in the code base is `src/atelier-view.ts`; `mcp` still opens none and still has 6 tools (VER-12, VER-19, VER-20).

## 0.1.2

- With no usable OS keychain (for example headless Linux) tokens now fall back to a 0600 file in a 0700 directory
  automatically, with one stderr notice; before, inkmiragian refused `noKeychain`. `INKMIRAGIAN_KEYCHAIN` stays as the override:
  `auto` (default), `keychain` (refuse if none) and `file` (old name `off`). `desk call datumleaf ...` needs no keychain.
- README and guide fixes: published on npm, token storage, the full command list, the live desk as model source, the
  `desk_call` description (no credential for Datumleaf).
- Model change (INK-R16 and the KeyStore, storeToken, VER and noKeychain texts) is staged on the desk, pending the owner's Save;
  `sysml-models/` must be pulled after that Save.

## 0.1.1

- Model backup: `sysml-models/` pulled from the inkmiragian desk at rev 21393c28 (Datumleaf part INK-R39, INK-R40; help INK-R41; VER-16, VER-17), stamp updated.
- The MCP handshake version (stdio server, SysMLEdge and Datumleaf adapters) is read from package.json at runtime,
  so it reports 0.1.1 and cannot drift again; a test checks it against package.json.

- Datumleaf is a product part beside SysMLEdge: `desk call datumleaf <tool>` relays only its 9 public read tools (resolve_part,
  get_specs, compare_parts, search_by_spec, cite, list_parameters, get_source, explain_discrepancy, get_history) to
  https://datumleaf.inkmirage.xyz/mcp. No login and no credential is sent; `prepare_write`, `submit_write` and unknown tools
  refuse `notReadOnly` before any connection; `desk status|diff|pull` on it refuse (`emptyExport`) and write nothing.
  `desk list` includes it (INK-R39, INK-R40).
- `--help`, `-h` and `help` print usage on stdout and exit 0, at the top level and after any command or subcommand
  (`inkmiragian help desk`). No command or an unknown one still prints usage on stderr and exits 2 (INK-R41).
- `desk pull --all` leaves out `proposals/` files; `desk list` of files does too (INK-R08).
- `desk pull --title T` and MCP `title`: the PR title; the default is kept (INK-R08).
- Retry with backoff on the desk's `temporarily_unavailable` (INK-R38).
- `desk_call` checks the allowlist before it connects to the desk (INK-R38).
- A desk rev or project id with unsafe characters is refused before anything is written (INK-R31).
- A failed pull rolls back: your branch, written files removed, local branch deleted (INK-R31).
- git add, commit and clean take literal pathspecs after `--` (INK-R20).
- Tokens, bearer values, auth headers and URL credentials are scrubbed from git and gh error text (INK-R17).
- URLs with a user name or password are refused; non-https stays refused except loopback (INK-R22).
- Each MCP tool has its own strict input schema (INK-R02).
- SysMLEdge 0.13.0: `desk pull --release Name@Letter` (stamp `release:` line, optional; v2 stamps still parse),
  `scripts/check-desk-release.mjs` and the `release` input of `stamp-verify/`, and the desk sharing ticket file
  written to disk by a pull, never staged (INK-R37).
