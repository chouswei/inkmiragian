# Changelog

## Unreleased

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
