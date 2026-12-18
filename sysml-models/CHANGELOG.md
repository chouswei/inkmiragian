# Changelog

## 2026-12-18 First model (model first, no product code)

- Added six model files under `models/`: interfaces, requirements (INK-R01 to INK-R36), behaviour, deploy, verification (VER-01 to VER-15, exam G), root.
- Auth follows the owner's 2026-12-18 11:07 decision: one InkMirage account sign-in by device authorization (RFC 8628), token in keychain or 0600 file, no token in any MCP tool I/O. This replaces per-desk keys written by `auth login`; the legacy per-desk key stays as `--with-token`. The account and desk side is an open dependency (INK-R29).
- v1 scope: six MCP tools (`desks_list`, `desk_status`, `desk_diff`, `desk_pull`, `stamp_verify`, `desk_call`); no `desk_propose`.
- Not validated by a parser (none runnable in the research clone).
- Owner review 2026-12-18 11:13: `desk_call` confirmed read-only (OQ-2 closed); loopback HTTP (INK-R03) moved to later, v1 is stdio only with no listener.
