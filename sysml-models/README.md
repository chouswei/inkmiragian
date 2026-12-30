# inkmiragian SysML v2 model

Synced copy of the live SysMLEdge desk `inkmiragian` (the model source) for `sysci-labs/systemiragian`; the stamp `.desk-rev` names the desk rev. Do not hand-edit; change the desk and pull.

inkmiragian is a local desk on the customer's machine that links the online InkMirage desks (SysMLEdge real; Datumleaf as a read-only part, no credential sent; Endleaf and Copperleaf as interface stubs). Agents are the main users: stdio MCP server first, thin CLI over the same core, GUI later and display-only.

## Files (`models/`, load order)

| File | Package | Content |
|---|---|---|
| `interfaces-inkmiragian.sysml` | InkmiragianInterfaces | enums, stamp, six MCP tool signatures, CLI commands, adapter port, account device-auth port (open dependency) |
| `requirements-inkmiragian.sysml` | InkmiragianRequirements | INK-R01 to INK-R36, each with a verification method and VER ids |
| `behaviour-inkmiragian.sysml` | InkmiragianBehaviour | auth login, desk pull with stamp and PR, desk_call relay, stamp verify in CI |
| `deploy-inkmiragian.sysml` | InkmiragianDeploy | customer machine, account service, online desks, git host, CI |
| `verification-inkmiragian.sysml` | InkmiragianVerification | VER-01 to VER-15 (VER-02 to VER-15 minus 11 are sandbox exam G cases) |
| `root-inkmiragian.sysml` | InkmiragianSystem | parts (core, mcp server, cli, adapters, key store, git bridge, stamp, auth client, gui placeholder), imports last |

## Validation

Not validated by a SysML parser. The SysMLEdge research clone has no installed `node_modules` and its `vendor/sysml-v2-grammar` is empty, so no parser was run. Only a brace-balance and id cross-reference check was done by hand (36 requirements, 15 verification cases, every referenced id defined). Run a SysML v2 parser before relying on it.

## Open items

- OQ-1 Account interface: `inkmirage-account` needs device authorization, token, revoke and introspection endpoints, and each desk must accept the token (INK-R29). Not built here.
- OQ-2 resolved 2026-12-18: `desk_call` is an allowlisted read-only relay (INK-R11), owner confirmed. Loopback HTTP (INK-R03) is later, not v1.
- OQ-3 Reuse of the SysMLEdge `sysmledge-client` core (licence and packaging) is undecided.
- OQ-4 Exam G needs a loopback SysMLEdge MCP face and an account device-auth stub in the sandbox; neither exists.
- OQ-5 Endleaf has no source export tool; Copperleaf is define-only.
