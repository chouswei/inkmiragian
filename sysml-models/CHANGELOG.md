# Changelog

## 2026-12-21 Token storage fallback (desk rev 737dd701, owner card t347s1564)

- Backup export of the inkmiragian desk at rev 737dd701 into `models/` (five files changed), stamp `sysml-models/.desk-rev` updated.
- requirements: INK-R16 now falls back to a 0600 file with one stderr notice when no usable keychain exists; `INKMIRAGIAN_KEYCHAIN` = auto | keychain | file.
- behaviour: `storeToken` comment matches. interfaces: `noKeychain` comment matches (only with `INKMIRAGIAN_KEYCHAIN=keychain`).
- root: `KeyStore` doc matches. verification: VER-10 steps match.

## 2026-12-21 Datumleaf part and help (desk rev 21393c28, owner cards t337s1505 and t338u)

- Backup export of the inkmiragian desk at rev 21393c28 into `models/` (six files), stamp `sysml-models/.desk-rev` updated.
- root: new part def `DatumleafAdapter` and part `inkmiragian.datumleaf`.
- interfaces: `DeskId` gains `datumleaf`; `CliSurface` lists `--help`, `-h`, `help`.
- requirements: INK-R39 DatumleafPart, INK-R40 DatumleafReadOnly (with noWriteTools, noCredential, noSync, builtinLink), INK-R41 HelpFlag (with helpStdout, usageUnchanged).
- verification: VER-16 (Datumleaf) and VER-17 (help).
- deploy: Datumleaf and the parts dictionary link.

## 2026-12-18 First model (model first, no product code)

- Added six model files under `models/`: interfaces, requirements (INK-R01 to INK-R36), behaviour, deploy, verification (VER-01 to VER-15, exam G), root.
- Auth follows the owner's 2026-12-18 11:07 decision: one InkMirage account sign-in by device authorization (RFC 8628), token in keychain or 0600 file, no token in any MCP tool I/O. This replaces per-desk keys written by `auth login`; the legacy per-desk key stays as `--with-token`. The account and desk side is an open dependency (INK-R29).
- v1 scope: six MCP tools (`desks_list`, `desk_status`, `desk_diff`, `desk_pull`, `stamp_verify`, `desk_call`); no `desk_propose`.
- Not validated by a parser (none runnable in the research clone).
- Owner review 2026-12-18 11:13: `desk_call` confirmed read-only (OQ-2 closed); loopback HTTP (INK-R03) moved to later, v1 is stdio only with no listener.
