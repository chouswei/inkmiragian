# Notice

systemiragian, the SysteMirage local desk formerly named inkmiragian, is licensed under Apache-2.0 (see LICENSE).

## Ported from SysMLEdge

The sync core is ported from the `sysmledge-client` that SysMLEdge added in its PR #327 (closes #317), as found in the
SysMLEdge repository at commit `69a3a85` (`src/client/core.ts`, `config.ts`, `stamp.ts`, `mcp-desk.ts`, `gap.ts`
excluded; `scripts/check-desk-stamp.mjs`; `src/ssot/zip.ts`; and the tests `test/client-pull.test.ts`,
`test/check-desk-stamp.test.ts`). SysMLEdge is owned by the same owner as this repository.

What changed in the port: the desk interface became the adapter port (id, stamp and file layout, read-only call
allowlist, `exportFile`, `callTool`); states and results follow the model (`inSync`, `drifted`, `noFile`,
`localEdit`); refusals carry a `RefusalCode`; pull checks the tree before anything else; the per-desk key
file was replaced by account sign-in with the legacy key kept under `auth login --with-token`.
