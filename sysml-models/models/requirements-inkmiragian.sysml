/*
  inkmiragian -- requirements, draft 2026-12-18 (model first).
  ID scheme: INK-Rnn (54 requirements; INK-R48 to INK-R54 at the end of this file). Every v1 scope item has one id.
  Code and tests must cite an id (AGENTS.md). Release gate = INK-R35 (exam G).
  Owner decisions: 2026-12-18 11:05 TPE (model first, v1 scope), 11:07 (auth like the GitHub app);
  2026-12-19 t231u (cleanups, 0.13.0 alignment, sign-in), t238u/t239u (one login, one shared token for all desks);
  2026-12-28 t469s2200 (Datumleaf graph reads in relay, argument error pass-through, local read-only visual Atelier desk).
*/
package InkmiragianRequirements {
  private import ScalarValues::*;
  private import InkmiragianInterfaces::*;

  requirement def InkReq {
    attribute method : VerificationMethod;
    attribute verifiedBy : String[0..*];   /* VER-xx ids in verification-inkmiragian.sysml */
    attribute group : String;
  }

  /* ---------- Product shape ---------- */
  requirement <'INK-R01'> LocalDesk : InkReq {
    doc /* inkmiragian SHALL be a local desk on the customer's machine that links online InkMirage desks through one core and one adapter per desk. */
    :>> method = VerificationMethod::inspection; :>> verifiedBy = ("VER-01"); :>> group = "shape";
  }
  requirement <'INK-R02'> StdioMcp : InkReq {
    doc /* The main surface SHALL be an MCP server over stdio, started by the agent. */
    :>> method = VerificationMethod::test; :>> verifiedBy = ("VER-03", "VER-04"); :>> group = "shape";
  }
  requirement <'INK-R03'> LoopbackHttp : InkReq {
    doc /* LATER (not v1, owner 2026-12-18): a future HTTP MCP SHALL bind 127.0.0.1 only and SHALL require a random local token held in a 0600 file. v1 is stdio only and opens no listener. */
    :>> method = VerificationMethod::test; :>> verifiedBy = ("VER-12"); :>> group = "security";
  }
  requirement <'INK-R04'> ThinCli : InkReq {
    doc /* A CLI SHALL map one to one onto the core operations and give the same result as the MCP tool. */
    :>> method = VerificationMethod::test; :>> verifiedBy = ("VER-05"); :>> group = "shape";
  }

  /* ---------- Tools ---------- */
  requirement <'INK-R05'> ToolDesksList : InkReq {
    doc /* desks_list SHALL return each linked desk with host, project, signedIn and entitled, and never a token or key. */
    :>> method = VerificationMethod::test; :>> verifiedBy = ("VER-03", "VER-14"); :>> group = "tools";
  }
  requirement <'INK-R06'> ToolDeskStatus : InkReq {
    doc /* desk_status SHALL report inSync, drifted, noFile or localEdit with the desk rev and both sha256 values. */
    :>> method = VerificationMethod::test; :>> verifiedBy = ("VER-03", "VER-07"); :>> group = "tools";
  }
  requirement <'INK-R07'> ToolDeskDiff : InkReq {
    doc /* desk_diff SHALL return a diff of the desk's current file against the repo's applied file and SHALL NOT write. */
    :>> method = VerificationMethod::test; :>> verifiedBy = ("VER-03"); :>> group = "tools";
  }
  requirement <'INK-R08'> ToolDeskPull : InkReq {
    doc /* desk_pull SHALL take one or more desk files, or --all (every file the desk exports), and SHALL be a no-op when every named file is in sync or absent on the desk; otherwise it SHALL create branch desk-pull/<rev>, write exactly the changed applied files of that one desk rev and the stamp in one commit, push and open a PR with the customer's own git and gh. A re-run on the same rev SHALL be a no-op while its branch is checked out; from another branch, when desk-pull/<rev> already exists, it SHALL refuse and write nothing. dryRun SHALL plan only. --all SHALL leave out proposals/ files. A caller MAY set the PR title (default: the files or release and the desk rev; one line, at most 200 characters). A pull SHALL write only through literal git pathspecs. If a git step fails before the push, the pull SHALL return to the original ref, remove the files it wrote and delete its local branch. */
    :>> method = VerificationMethod::test; :>> verifiedBy = ("VER-03", "VER-06", "VER-07"); :>> group = "tools";
  }
  requirement <'INK-R09'> PullGuards : InkReq {
    doc /* desk_pull SHALL refuse on a dirty tree and SHALL refuse when the local applied file differs from its stamp. */
    :>> method = VerificationMethod::test; :>> verifiedBy = ("VER-08"); :>> group = "tools";
  }
  requirement <'INK-R10'> ToolStampVerify : InkReq {
    doc /* stamp_verify SHALL compare the sha256 of every named applied file, or of every file the stamp lists when no file is named, with the stamp, locally, with no network and no token. With a legacy single-file stamp and no file named it SHALL refuse with exit 2. A CI release check SHALL compare the stamp's release line with a named release, locally. */
    :>> method = VerificationMethod::test; :>> verifiedBy = ("VER-08", "VER-11"); :>> group = "tools";
  }
  requirement <'INK-R11'> ToolDeskCall : InkReq {
    doc /* desk_call SHALL relay a call to a linked online desk, adding the stored credential itself, and SHALL pass only calls on the adapter's read-only allowlist (owner confirmed read-only, 2026-12-18). */
    :>> method = VerificationMethod::test; :>> verifiedBy = ("VER-09"); :>> group = "tools";
  }
  requirement <'INK-R12'> NoPropose : InkReq {
    doc /* v1 SHALL NOT offer desk_propose or any tool that writes to an online desk. */
    :>> method = VerificationMethod::inspection; :>> verifiedBy = ("VER-01", "VER-09"); :>> group = "tools";
  }
  requirement <'INK-R13'> PrIsHumanGate : InkReq {
    doc /* The pull request SHALL be the human gate. inkmiragian SHALL NOT merge, push to the default branch or force push. */
    :>> method = VerificationMethod::test; :>> verifiedBy = ("VER-06"); :>> group = "tools";
  }

  /* ---------- Auth (owner 2026-12-18 11:07, supersedes per-desk auth login) ---------- */
  requirement <'INK-R14'> DeviceLogin : InkReq {
    doc /* auth login SHALL use OAuth 2.0 device authorization (RFC 8628): show a user code and URL, wait for browser approval at account.inkmirage.xyz, receive a scoped, expiring, revocable access token and a refresh token covering every desk the account is entitled to. Login SHALL always need a human browser approval. One login SHALL yield one account token that the client sends to every desk the account entitles; the client SHALL store one token per account, not one per desk, and one refresh and one logout revoke apply to all desks. */
    :>> method = VerificationMethod::test; :>> verifiedBy = ("VER-02"); :>> group = "auth";
  }
  requirement <'INK-R15'> AuthLifecycle : InkReq {
    doc /* auth logout SHALL revoke server side and delete locally. auth status SHALL show account, reachable desks and expiry. auth switch SHALL change account or host. auth refresh SHALL renew the token. auth login --with-token SHALL read a token from stdin for headless use. */
    :>> method = VerificationMethod::test; :>> verifiedBy = ("VER-02"); :>> group = "auth";
  }
  requirement <'INK-R16'> TokenStorage : InkReq {
    doc /* The client SHALL keep every account token, refresh token and legacy desk key in the operating system keychain (macOS Keychain, Windows Credential Manager, libsecret) and SHALL never write one to a log. When no usable keychain exists it SHALL fall back to a 0600 file in a 0700 directory and print one stderr notice saying where tokens are stored and how to force a mode. INKMIRAGIAN_KEYCHAIN overrides this: unset or auto means the keychain, else the file; keychain means the keychain only and refuses with RefusalCode noKeychain when none is usable; file (old name off) means always the file, with no notice. */
    :>> method = VerificationMethod::test; :>> verifiedBy = ("VER-02", "VER-10"); :>> group = "auth";
  }
  requirement <'INK-R17'> NoSecretInToolIO : InkReq {
    doc /* No MCP tool SHALL take or return a token or key, and tokens SHALL NOT appear in MCP replies, logs or error text. Agents use desks through inkmiragian and never see credentials. Bearer values, Authorization headers and URL credentials SHALL be removed from git and gh error text. Secrets SHALL pass to keychain tools on stdin, never argv. */
    :>> method = VerificationMethod::test; :>> verifiedBy = ("VER-14"); :>> group = "security";
  }
  requirement <'INK-R29'> AccountInterface : InkReq {
    doc /* DEPENDENCY, not implemented here: inkmirage-account SHALL provide device authorization, token, revoke and introspection or entitlement endpoints, and each desk SHALL accept the Bearer token and enforce per-desk entitlement scope. Until then, only the legacy path (R30) works. */
    :>> method = VerificationMethod::analysisMethod; :>> verifiedBy = ("VER-02"); :>> group = "auth";
  }
  requirement <'INK-R30'> LegacyKey : InkReq {
    doc /* An existing per-desk key (e.g. SYSMLEDGE_KEY) MAY be used through auth login --with-token, stored under R16 and never exposed under R17. */
    :>> method = VerificationMethod::test; :>> verifiedBy = ("VER-10"); :>> group = "auth";
  }

  /* ---------- Stamp and CI ---------- */
  requirement <'INK-R18'> StampFormat : InkReq {
    doc /* The stamp sysml-models/.desk-rev version 2 SHALL hold projectId, rev, desk: sysmledge|endleaf|copperleaf, stampVersion: 2, and one line file: <repo path> <sha256> (64 hex of that applied file's bytes) per applied file. A legacy single-file stamp (projectId, rev, sha256) SHALL still parse. Parsers SHALL ignore unknown lines. An optional line release: <Name@Letter> SHALL name the release a pull was of. Absent for a plain pull. */
    :>> method = VerificationMethod::test; :>> verifiedBy = ("VER-07", "VER-11"); :>> group = "stamp";
  }
  requirement <'INK-R19'> CiStampVerify : InkReq {
    doc /* The stamp-verify CI action SHALL take an input files (space-separated repo paths; default empty means every file the stamp lists) and SHALL run in CI with no token and no network and exit 1 on drift. It proves the files equal the stamp, not that the stamp is the latest rev. */
    :>> method = VerificationMethod::demonstration; :>> verifiedBy = ("VER-11"); :>> group = "stamp";
  }

  /* ---------- Security ---------- */
  requirement <'INK-R20'> OwnGit : InkReq {
    doc /* Git and PR steps SHALL call the customer's own git and gh. inkmiragian SHALL NOT read, copy, store or send git or GitHub credentials. */
    :>> method = VerificationMethod::test; :>> verifiedBy = ("VER-13"); :>> group = "security";
  }
  requirement <'INK-R21'> NoRepoDataToDesks : InkReq {
    doc /* No repo URL, branch name, path outside the applied file, commit or git credential SHALL be sent to an online desk. Desks see only rev, hash and export reads. */
    :>> method = VerificationMethod::test; :>> verifiedBy = ("VER-13"); :>> group = "security";
  }
  requirement <'INK-R22'> HttpsOnly : InkReq {
    doc /* Calls to desks and the account host SHALL use https; plain http is allowed only to loopback. A URL with a user name or password SHALL be refused. */
    :>> method = VerificationMethod::test; :>> verifiedBy = ("VER-10"); :>> group = "security";
  }
  requirement <'INK-R31'> FailClosed : InkReq {
    doc /* A rejected credential, an empty export or an adapter stub SHALL refuse with a code and write nothing to the repo. A desk rev or project id that does not match [A-Za-z0-9][A-Za-z0-9._:-]{0,127} SHALL refuse before any write. */
    :>> method = VerificationMethod::test; :>> verifiedBy = ("VER-15"); :>> group = "security";
  }
  requirement <'INK-R32'> LocalOnlyBinding : InkReq {
    doc /* inkmiragian mcp and non-view CLI commands SHALL open no listener in v1 (R03 HTTP MCP is later); inkmiragian atelier view MAY bind 127.0.0.1 only and SHALL never bind a remote interface. Outbound calls SHALL go only to the account host, linked desk hosts, Datumleaf and Atelier, and, for schematic_digest, the local memnet serve on 127.0.0.1 (INK-R49). */
    doc /* Reason: updated 2026-12-28 (t469s2200) to allow the loopback-only human visual Atelier desk (INK-R43) while keeping stdio MCP and all remote-listener bans intact. */
    :>> method = VerificationMethod::test; :>> verifiedBy = ("VER-12", "VER-13"); :>> group = "security";
  }

  /* ---------- Adapters and later surfaces ---------- */
  requirement <'INK-R23'> SysmledgeAdapter : InkReq {
    doc /* The SysMLEdge adapter SHALL be real: status through rev_status, export through exportDesk, call allowlist for desk_call. */
    :>> method = VerificationMethod::test; :>> verifiedBy = ("VER-03", "VER-09"); :>> group = "adapters";
  }
  requirement <'INK-R24'> StubAdapters : InkReq {
    doc /* The Endleaf and Copperleaf adapters SHALL implement the port as stubs that refuse with adapterStub. Copperleaf is define-only; Endleaf has no export tool yet. */
    :>> method = VerificationMethod::test; :>> verifiedBy = ("VER-15"); :>> group = "adapters";
  }
  requirement <'INK-R25'> GuiPlaceholder : InkReq {
    doc /* A GUI is out of v1. It is a placeholder part that may later read desks_list, desk_status and desk_diff and SHALL NOT write. */
    :>> method = VerificationMethod::inspection; :>> verifiedBy = ("VER-01"); :>> group = "adapters";
  }

  /* ---------- Behaviour contracts ---------- */
  requirement <'INK-R26'> ExitCodes : InkReq {
    doc /* CLI exit codes: 0 ok, 1 drifted or refused, 2 usage. */
    :>> method = VerificationMethod::test; :>> verifiedBy = ("VER-05"); :>> group = "cli";
  }
  requirement <'INK-R27'> RefusalCodes : InkReq {
    doc /* Every refusal SHALL be compact JSON with a RefusalCode value. */
    :>> method = VerificationMethod::test; :>> verifiedBy = ("VER-15"); :>> group = "tools";
  }
  requirement <'INK-R28'> MutatingAnnotation : InkReq {
    doc /* desk_pull SHALL be annotated mutating in MCP tool annotations; schematic_digest SHALL be annotated mutating only when dryRun is false (INK-R48); all other tools read-only. */
    :>> method = VerificationMethod::inspection; :>> verifiedBy = ("VER-03"); :>> group = "tools";
  }
  requirement <'INK-R33'> Idempotent : InkReq {
    doc /* A second desk_pull on an unchanged desk SHALL be a no-op. A changed desk SHALL give a new branch and PR. */
    :>> method = VerificationMethod::test; :>> verifiedBy = ("VER-07"); :>> group = "tools";
  }

  /* ---------- Cleanups and SysMLEdge 0.13.0 alignment (owner t231u, 2026-12-19); added after #7 and #8 merged ---------- */
  requirement <'INK-R37'> ReleasePull : InkReq {
    doc /* desk_pull MAY take a release written Name@Letter; the stamp SHALL then carry release: and the commit and PR SHALL name it. When the desk export holds a sharing ticket file (.sysmledge/desk-access.json), desk_pull SHALL write it to disk after the commit, never stage it, and SHALL never print, log, return or commit its text. */
    :>> method = VerificationMethod::test; :>> verifiedBy = ("VER-07"); :>> group = "tools";
  }
  requirement <'INK-R38'> DeskCallGuard : InkReq {
    doc /* desk_call SHALL check its allowlist before it connects to a desk. It SHALL retry the desk's temporarily_unavailable up to three times with backoff (0.5 s, 1.5 s, 4 s). */
    :>> method = VerificationMethod::test; :>> verifiedBy = ("VER-03"); :>> group = "tools";
  }

  /* ---------- Datumleaf part and help (owner 2026-12-21 t331u, t332u, t334u) ---------- */
  requirement <'INK-R39'> DatumleafPart : InkReq {
    doc /* inkmiragian SHALL include a Datumleaf adapter as a product part beside the SysMLEdge adapter, reaching the public Datumleaf MCP at https://datumleaf.inkmirage.xyz/mcp. */
    doc /* Reason: owner 2026-12-21 t334u, Datumleaf is a part in inkmiragian. */
    :>> method = VerificationMethod::test; :>> verifiedBy = ("VER-16"); :>> group = "adapters";
  }
  requirement <'INK-R40'> DatumleafReadOnly : InkReq {
    doc /* desk_call to Datumleaf SHALL relay only the 13 public read tools: resolve_part, get_specs, compare_parts, search_by_spec, cite, list_parameters, get_source, explain_discrepancy, get_history, neighbors, traverse, path and guide, checked before any connection. */
    doc /* Reason: the hosted Datumleaf also offers prepare_write and submit_write, which write to the dictionary. */
    requirement noWriteTools : InkReq {
      doc /* desk_call to Datumleaf SHALL refuse prepare_write, submit_write and any tool outside that list with notReadOnly. */
    }
    requirement noCredential : InkReq {
      doc /* inkmiragian SHALL send no account token, desk key or other credential to Datumleaf. */
      doc /* Reason: Datumleaf reads are public; contributor writes are signed with the contributor's own key, which inkmiragian never holds. */
    }
    requirement noSync : InkReq {
      doc /* desk_status, desk_diff and desk_pull on Datumleaf SHALL refuse with a code and write nothing. */
      doc /* Reason: Datumleaf has no export and no stamp in the customer repo. */
    }
    requirement builtinLink : InkReq {
      doc /* Datumleaf SHALL be reachable by the desk name datumleaf without login, unless a linked desk named datumleaf is already known. */
    }
    requirement graphReads : InkReq {
      doc /* Datumleaf graph traversal reads (neighbors, traverse, path) and guide SHALL be relayed read-only without credentials. */
      doc /* Reason: graph capability is top priority (t361u, t469s2200); IM-71 found these four read-only tools refused notReadOnly. */
    }
    :>> method = VerificationMethod::test; :>> verifiedBy = ("VER-16"); :>> group = "adapters";
  }
  requirement <'INK-R41'> HelpFlag : InkReq {
    doc /* inkmiragian --help, -h and help, at the top level and after any command or subcommand, SHALL print the usage text and exit 0. */
    doc /* Reason: owner 2026-12-21 t332u, write help; 0.1.0 answered --help with "--help needs a value" and exit 2. */
    requirement helpStdout : InkReq {
      doc /* Help text SHALL go to stdout. */
    }
    requirement usageUnchanged : InkReq {
      doc /* A missing or unknown command without a help flag SHALL keep exit 2 (INK-R26). */
    }
    :>> method = VerificationMethod::test; :>> verifiedBy = ("VER-17"); :>> group = "cli";
  }


  /* ---------- Datumleaf argument errors and visual Atelier desk (owner 2026-12-28 t469s2200) ---------- */
  requirement <'INK-R42'> DatumleafArgumentErrors : InkReq {
    doc /* When Datumleaf returns an argument error, desk_call SHALL pass the error message through as an invalidArguments refusal instead of reporting "unreadable reply". */
    doc /* Reason: IM-71 exam found get_history and explain_discrepancy argument errors were masked as "unreadable reply" when the MCP error reply was not JSON. */
    requirement noMasking : InkReq {
      doc /* A non-JSON error reply from Datumleaf SHALL surface the desk's error text, redacted for credentials (INK-R17), rather than a generic parse failure. */
    }
    :>> method = VerificationMethod::test; :>> verifiedBy = ("VER-18"); :>> group = "adapters";
  }
  requirement <'INK-R43'> AtelierViewCommand : InkReq {
    doc /* inkmiragian atelier view SHALL serve a local, loopback-only, read-only web page for humans showing an Atelier session as a graph. */
    doc /* Reason: owner 2026-12-28 t469u/t469s2200, a visual desk of Atelier for humans, with graph features as top priority (t361u). */
    requirement loopbackOnly : InkReq {
      doc /* The local HTTP server SHALL bind 127.0.0.1 only and SHALL open no remote listener. */
    }
    requirement readOnlySurface : InkReq {
      doc /* The web page and its local HTTP server SHALL perform no writes to Atelier, SysMLEdge, Datumleaf or the local repo, accepting GET requests only. */
    }
    requirement noBrowserKeyExposure : InkReq {
      doc /* The web page, its local JSON endpoints and logs SHALL never expose the Atelier key, desk token or any credential (INK-R17). */
    }
    :>> method = VerificationMethod::test; :>> verifiedBy = ("VER-12", "VER-19"); :>> group = "atelier-view";
  }
  requirement <'INK-R44'> AtelierGraphModel : InkReq {
    doc /* The visual Atelier desk SHALL render an Atelier session as a directed graph of rows, Atelier links and cross-desk references. */
    requirement rowNodes : InkReq {
      doc /* Atelier rows in the session SHALL appear as atelierRow nodes. */
    }
    requirement atelierEdges : InkReq {
      doc /* Atelier links between rows SHALL appear as atelierLink edges. */
    }
    requirement crossDeskEdges : InkReq {
      doc /* References in row text to SysMLEdge desk revisions (projectId@rev), proposals and Datumleaf parts (partId@atSeq) SHALL appear as deskRev, proposal and datumleafPart nodes with edges from the referencing row. */
    }
    :>> method = VerificationMethod::test; :>> verifiedBy = ("VER-20"); :>> group = "atelier-view";
  }
  requirement <'INK-R45'> AtelierGraphStaleness : InkReq {
    doc /* The visual Atelier desk SHALL flag referenced desk revisions and Datumleaf parts as stale when the live target has moved. */
    requirement deskRevStale : InkReq {
      doc /* A referenced projectId@rev SHALL be flagged stale with currentRef when desk_status reports a different current rev. */
    }
    requirement datumleafSeqStale : InkReq {
      doc /* A referenced partId@atSeq SHALL be flagged stale with currentRef when Datumleaf resolve_part or get_history reports a newer audit sequence than atSeq. */
    }
    :>> method = VerificationMethod::test; :>> verifiedBy = ("VER-20"); :>> group = "atelier-view";
  }
  requirement <'INK-R46'> AtelierViewReadToolsOnly : InkReq {
    doc /* The visual Atelier desk SHALL build the graph using only existing read tools and the user's own Atelier key from the OS keychain. */
    requirement existingReadsOnly : InkReq {
      doc /* It SHALL call only Atelier search, read, traverse and changes; desk_status; and Datumleaf resolve_part and get_history. */
    }
    requirement keychainAtelierKey : InkReq {
      doc /* It SHALL read the user's own Atelier key from the OS keychain through KeyStore (INK-R16, INK-R17) and SHALL never accept a key in a URL, CLI flag or browser storage. */
    }
    :>> method = VerificationMethod::test; :>> verifiedBy = ("VER-19"); :>> group = "atelier-view";
  }
  requirement <'INK-R47'> AtelierViewV1ScopeAndLater : InkReq {
    doc /* v1 of inkmiragian atelier view SHALL be read-only and single-session; editing, multi-session merge, live WebSocket push, typed Atelier link writes and SysMLEdge model diff overlays are LATER (out of v1). */
    doc /* Reason: keep v1 small and verifiable on existing read tools before adding write paths or streaming. */
    :>> method = VerificationMethod::inspection; :>> verifiedBy = ("VER-20"); :>> group = "atelier-view";
  }

  /* ---------- Build and release ---------- */
  requirement <'INK-R34'> Packaging : InkReq {
    doc /* inkmiragian SHALL be TypeScript on Node 22 or newer, published for npx, using the official MCP SDK for stdio, and reusing the SysMLEdge client core where licence allows (open question OQ-3). */
    :>> method = VerificationMethod::inspection; :>> verifiedBy = ("VER-01"); :>> group = "release";
  }
  requirement <'INK-R35'> ExamG : InkReq {
    doc /* No release before sandbox exam G passes with evidence in evidence/G.txt, on a loopback sandbox with throwaway keys and a local bare remote. */
    :>> method = VerificationMethod::test; :>> verifiedBy = ("VER-02", "VER-03", "VER-04", "VER-05", "VER-06", "VER-07", "VER-08", "VER-09", "VER-10", "VER-12", "VER-13", "VER-14", "VER-15"); :>> group = "release";
  }
  requirement <'INK-R36'> ModelFirst : InkReq {
    doc /* Product code SHALL trace to an INK-R id; a change to behaviour starts with a change to this model. */
    :>> method = VerificationMethod::inspection; :>> verifiedBy = ("VER-01"); :>> group = "release";
  }

  /* ---------- Schematic digest into MemNet (owner card t813s4032, 2026-12-29) ---------- */
  requirement <'INK-R48'> SchematicDigestTool : InkReq {
    doc /* inkmiragian SHALL offer schematic_digest as its seventh MCP tool, and inkmiragian schematic digest <file> as the CLI command with the same result, reading an Autodesk Fusion / Eagle schematic (.sch XML) into a MemNet circuit graph. */
    doc /* Reason: owner idea relayed 2026-12-29, edit the circuit in the knowledge graph, then project it as an Endleaf circuits document; owner card t813s4032 places it inside inkmiragian. */
    requirement inputs : InkReq {
      doc /* schematic_digest SHALL take file, doc, optional session, dryRun (default true) and prune (default false), and an optional local serve port. */
    }
    requirement dryRunOption : InkReq {
      doc /* With dryRun true, schematic_digest SHALL parse the file and return counts, warnings and the source sha256, and SHALL NOT connect to MemNet. */
    }
    requirement sessionRequired : InkReq {
      doc /* With dryRun false, schematic_digest SHALL need session and SHALL refuse with a code and write nothing when it is missing. */
    }
    requirement noSessionLifecycle : InkReq {
      doc /* schematic_digest SHALL NOT open, close or change the limits of a MemNet session; the target session is opened beforehand with the circuit SCHEMA map. */
    }
    requirement missingLabels : InkReq {
      doc /* When the target session lacks a circuit node label, schematic_digest SHALL refuse and return the SCHEMA map lines to use, writing nothing. */
    }
    requirement xmlGuards : InkReq {
      doc /* The XML reader SHALL resolve no DTD and no external entity, SHALL cap the file size, and SHALL refuse a non-XML or pre-version-6 .sch file with a code. */
    }
    :>> method = VerificationMethod::test; :>> verifiedBy = ("VER-21", "VER-22"); :>> group = "schematic-digest";
  }

  requirement <'INK-R49'> LocalMemNetServeWrite : InkReq {
    doc /* With dryRun false, schematic_digest SHALL write the circuit graph to the local memnet serve on 127.0.0.1 from its first release. */
    doc /* Reason: owner card t813s4032, option (b): the tool writes to the local memnet serve on 127.0.0.1 from the start. */
    requirement loopbackOnly : InkReq {
      doc /* schematic_digest SHALL connect to memnet serve only on 127.0.0.1 (or ::1) and SHALL refuse any other host. */
    }
    requirement noCredential : InkReq {
      doc /* schematic_digest SHALL send no credential to memnet serve and SHALL never print or log a session id (INK-R17). */
    }
    :>> method = VerificationMethod::test; :>> verifiedBy = ("VER-22"); :>> group = "schematic-digest";
  }

  requirement <'INK-R50'> SchematicGraphSchema : InkReq {
    doc /* The circuit graph SHALL use the eight node labels SchDoc, SchSheet, SchPart, SchGate, SchPin, SchNet, SchSeg and SchLabel, and the eleven edge types hasSheet, sheetOf, gateOf, pinOf, pinGate, pinOnNet, segOf, segOnSheet, segPin, labelOf and labelOnSheet. */
    doc /* Reason: Endleaf needs nets as first-class nodes with pin endpoints, and sheet membership of parts and net segments to draw net by net and print xref sheet numbers. */
    requirement stableKeys : InkReq {
      doc /* Every node SHALL carry a key property built from the document key doc and the Eagle names: <doc>, <doc>/sheet/<n>, <doc>/part/<name>, <doc>/gate/<part>/<gate>, <doc>/pin/<part>/<gate>/<pin>, <doc>/net/<name>, <doc>/seg/<net>/<sheet>/<i> and <doc>/label/<net>/<sheet>/<i>/<j>. */
    }
    requirement netsFirstClass : InkReq {
      doc /* Each net SHALL be a SchNet node, each pin of each placed gate a SchPin node, joined by pinOnNet (SchPin to SchNet) and pinOf (SchPin to SchPart). */
    }
    requirement sheetMembership : InkReq {
      doc /* Each SchGate SHALL link to its SchSheet by sheetOf, and each SchSeg and SchLabel to its SchSheet by segOnSheet and labelOnSheet. */
    }
    requirement xrefFlag : InkReq {
      doc /* Each SchLabel SHALL carry xref true when its Eagle label has xref="yes". */
    }
    requirement provenance : InkReq {
      doc /* Every imported node SHALL carry src=<doc> and every imported edge SHALL carry srcDoc=<doc>, and both gen=<n>, the import generation. */
    }
    :>> method = VerificationMethod::test; :>> verifiedBy = ("VER-21"); :>> group = "schematic-digest";
  }

  requirement <'INK-R51'> SchematicReimportIdempotent : InkReq {
    doc /* Importing the same schematic again into the same session SHALL leave the same graph: no duplicate nodes or edges. */
    requirement nodeMerge : InkReq {
      doc /* Nodes SHALL be written with MERGE on label and key, then SET of the imported properties. */
    }
    requirement edgeDiff : InkReq {
      doc /* Edges SHALL be created only when no edge of the same type, ends and srcDoc=<doc> exists, found by a read first. */
    }
    requirement staleNotDeleted : InkReq {
      doc /* An imported item of this doc absent from the new file SHALL be marked stale=true and SHALL NOT be deleted unless prune is true. */
    }
    requirement pruneScope : InkReq {
      doc /* prune SHALL delete only stale nodes with src=<doc> and stale edges with srcDoc=<doc>. */
    }
    requirement keepManualEdits : InkReq {
      doc /* A re-import SHALL NOT change or remove properties that schematic_digest does not write. */
    }
    requirement sameFileNoop : InkReq {
      doc /* When the file sha256 equals the sourceSha256 stored on SchDoc, a write SHALL be a no-op. */
    }
    :>> method = VerificationMethod::test; :>> verifiedBy = ("VER-22"); :>> group = "schematic-digest";
  }

  requirement <'INK-R52'> SchematicNoGeometry : InkReq {
    doc /* schematic_digest SHALL NOT model or store wire points, junctions, symbol shapes or part, gate or label positions (x, y, rot). */
    doc /* Reason: owner card t813s4032, no geometry. */
    :>> method = VerificationMethod::test; :>> verifiedBy = ("VER-21"); :>> group = "schematic-digest";
  }

  requirement <'INK-R53'> SchematicCoverage : InkReq {
    doc /* v1 SHALL read sheets and their descriptions, parts (name, value, library, deviceset, device, technology), the package from the library device, placed gate instances and their sheet, symbol pins and pin-to-pad connects, nets and net classes, net segments, pinrefs, labels and xrefs, multi-gate parts and supply symbols. */
    requirement outOfV1 : InkReq {
      doc /* Boards, buses, part and device attributes other than value, plain texts, frames, hierarchical modules, variants and net classes as nodes are out of v1 and SHALL be reported as warnings with counts, never dropped silently. */
    }
    :>> method = VerificationMethod::test; :>> verifiedBy = ("VER-21"); :>> group = "schematic-digest";
  }

  requirement <'INK-R54'> SchematicFixturePrivacy : InkReq {
    doc /* The public repository, its tests and fixtures, README, CHANGELOG, PR text and npm package SHALL contain only synthetic schematic fixtures. */
    doc /* Reason: the first real schematic is private. */
    requirement privateLocalOnly : InkReq {
      doc /* A private schematic SHALL be read only from a local path outside the repository, and its names SHALL NOT appear in public text. */
    }
    :>> method = VerificationMethod::inspection; :>> verifiedBy = ("VER-21"); :>> group = "schematic-digest";
  }
}
