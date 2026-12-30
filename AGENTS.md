# AGENTS.md — systemiragian (SysteMirage local desk, formerly inkmiragian)

Model first. The live SysMLEdge desk `inkmiragian` is the model source; `sysml-models/models/*.sysml` is its synced copy and is never hand-edited. Order of work: stage the change on the desk, validate it, get the owner's Save, then open the export PR, then open the code PR.

- Code must trace to an `INK-Rnn` requirement (`requirements-inkmiragian.sysml`). Cite the id in the code, tests and PR text.
- A behaviour change starts as a model change in its own PR; code follows.
- No feature outside the model: no `desk_propose`, no token or key in any MCP tool input or output, no repo data sent to a desk, no merge or push to the default branch by the tool.
- Exam G (`VER-*` with `exam = true`) must pass before any release.
- Never put keys, tokens or tickets in files, logs, commits or PRs. Owner merges every PR.
- Model export PRs (only `sysml-models/` and `sysml-models/.desk-rev`) carry no CHANGELOG line; the desk revision in `sysml-models/.desk-rev` and the owner's approval record the change.
