/*
  inkmiragian -- requirements, draft 2026-12-18 (model first).
  ID scheme: INK-Rnn (77 requirements; INK-R48 to INK-R58 in the schematic section; INK-R59 to INK-R77, score mode, Atelier view fixes and GUI polish, at the end). Every v1 scope item has one id.
  Code and tests must cite an id (AGENTS.md). Release gate = INK-R35 (exam G).
  Owner decisions: 2026-12-18 11:05 TPE (model first, v1 scope), 11:07 (auth like the GitHub app);
  2026-12-19 owner decision (cleanups, 0.13.0 alignment, sign-in), owner decision (one login, one shared token for all desks);
  2026-12-28 owner decision (Datumleaf graph reads in relay, argument error pass-through, local read-only visual Atelier desk).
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
    doc /* systemiragian is the bridge between the human, the AI agents, the online desks, and the applications in the user's PC. */
    requirement detailedBehaviour {
      doc /* systemiragian SHALL be the single local bridge on the user's PC, with one core and one adapter per desk, between the user's tools and files, all seven online desks (SysMLEdge, Atelier, Solidleaf, Copperleaf, Datumleaf, Endleaf and Syngraph), and the user's own MemNet graph, which it reaches only through the owning desk's adapter. */
    }
    requirement graphExchange {
      doc /* Exchanges between systemiragian and a desk SHALL carry graphs; SysML and other text or exchange formats SHALL be produced only at the boundary, for the user's files. */
    }
    requirement reviewedChanges {
      doc /* systemiragian SHALL let the user, working with agents on their PC, exchange local hardware and software work with their online desks as reviewed changes matching the model, and send every gap found in local work back to the relevant desk model as a proposal or a flagged difference, with all online desk writes limited to proposals that only a human can save. */
    }
    requirement fourEnds {
      doc /* The root part shall model the four ends as SystemiragianDeskAdapters::HumanEnd, AgentEnd, OnlineDesksEnd and PcApplicationsEnd, joined by the paths appToDesk, deskToApp, agentToDesk, agentToApp, humanToApp, deskToHuman, humanToSave and appToDatumleafParts (INK-R164, INK-R165). */
    }
    doc /* Reason: Derived from inkmirage-platform@426cfa56 SM-R-4, a step of the platform root SM-R-1. Local hardware tools: INK-R48, INK-R78 and INK-R86. Desk listing, status, differences, pull and stamp verification: INK-R05 to INK-R10. Reviewed pull requests, proposals and human Save: INK-R12, INK-R13, INK-R84, INK-R85 and INK-R94. Gaps returned from local work: INK-R92 to INK-R94. The existing limits on what is sent to desks still apply (INK-R17, INK-R21). */
    :>> method = VerificationMethod::inspection; :>> verifiedBy = ("VER-01", "VER-132"); :>> group = "shape";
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
    doc /* desks_list SHALL return each linked desk with host, project, signedIn and entitled, and never a token or key. In the Rust build it SHALL also list all seven product desks (SysMLEdge, Atelier, Solidleaf, Copperleaf, Datumleaf, Endleaf and Syngraph), each with its adapter status: available, or unavailable with the refusal code of that desk (INK-R144). */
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
    doc /* inkmiragian SHALL NOT save, commit or merge on any online desk; its only writes to an online desk SHALL be staging proposals as INK-R84, INK-R85, INK-R94, INK-R139 and INK-R140 allow and, in the Rust build, digest writes into the owning desk's working graph as INK-R148 allows, under the user's own desk key; every change to the desk record SHALL remain a human-gated Save on the desk. */
    doc /* Reason: preserves the human Save on every online desk while allowing mechanism digest proposals and lesson transfer proposals to be staged for review. */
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
    doc /* The stamp sysml-models/.desk-rev version 2 SHALL hold projectId, rev, desk: sysmledge|atelier|solidleaf|copperleaf|datumleaf|endleaf|syngraph, stampVersion: 2, and one line file: <repo path> <sha256> (64 hex of that applied file's bytes) per applied file. A legacy single-file stamp (projectId, rev, sha256) SHALL still parse. Parsers SHALL ignore unknown lines. An optional line release: <Name@Letter> SHALL name the release a pull was of. Absent for a plain pull. */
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
    doc /* inkmiragian mcp and non-view CLI commands SHALL open no listener in v1 (R03 HTTP MCP is later); inkmiragian atelier view MAY bind 127.0.0.1 only and SHALL never bind a remote interface. Outbound calls SHALL go only to the account host, linked desk hosts, Datumleaf and Atelier, and, for every MemNet read or write of schematic_digest, mechanism_digest, circuit_digest, graph_view and lesson storage and transfer, the owning desk's public face through that desk's adapter (INK-R49, INK-R83, INK-R91, INK-R108, INK-R139, INK-R140), and, only for the npm wrapper downloading release binaries and their checksums, the GitHub Releases of sysci-labs/systemiragian and its download hosts over HTTPS (INK-R34), and, for report_feedback and systemiragian feedback, the systemiragian feedback server set by the SYSTEMIRAGIAN_FEEDBACK_URL configuration, which has no default (INK-R115, INK-R130). No outbound call, redirect or fallback SHALL connect directly to a MemNet engine, including a private or per-product memnet serve, or directly to the MemNet gateway or to MemNet, over any network; the user's online graph SHALL be reached only through the product desks (INK-R140). Every MemNet read or write SHALL go through the owning desk's adapter to that desk's public face and SHALL pass the own-graph check of INK-R83 through that desk. */
    doc /* Reason: updated 2026-12-28 (owner decision) to allow the loopback-only human visual Atelier desk (INK-R43) while keeping stdio MCP and all remote-listener bans intact. The shared MemNet gateway exists only inside the operator's private network and is never public, so a user's PC cannot reach it. Only the desks use that gateway; systemiragian uses the desks' public faces. */
    :>> method = VerificationMethod::test; :>> verifiedBy = ("VER-12", "VER-13"); :>> group = "security";
  }

  /* ---------- Adapters and later surfaces ---------- */
  requirement <'INK-R23'> SysmledgeAdapter : InkReq {
    doc /* The SysMLEdge adapter SHALL be real: status through rev_status, export through exportDesk, call allowlist for desk_call. */
    :>> method = VerificationMethod::test; :>> verifiedBy = ("VER-03", "VER-09"); :>> group = "adapters";
  }
  requirement <'INK-R24'> StubAdapters : InkReq {
    doc /* In the Rust build, the Endleaf and Copperleaf adapters SHALL be desk adapters under INK-R146, INK-R155 and INK-R157, no longer stubs: each serves the operations its desk's public face provides and refuses an operation the face does not yet provide with that desk's named code (endleafExportUnavailable, copperleafFaceUnavailable), writing nothing. The Node release keeps its adapterStub refusals. The Copperleaf circuit adapter MAY only read a circuit baseline, read the human Save state of a circuit proposal as INK-R95 requires, and stage proposals as INK-R94 allows. */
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
    doc /* desk_pull SHALL be annotated mutating in MCP tool annotations; schematic_digest SHALL be annotated mutating only when dryRun is false (INK-R48); mechanism_digest SHALL be annotated mutating only when dryRun is false (INK-R78); circuit_digest SHALL be annotated mutating only when dryRun is false (INK-R86); report_feedback SHALL be annotated mutating (INK-R128); all other tools read-only. */
    :>> method = VerificationMethod::inspection; :>> verifiedBy = ("VER-03"); :>> group = "tools";
  }
  requirement <'INK-R33'> Idempotent : InkReq {
    doc /* A second desk_pull on an unchanged desk SHALL be a no-op. A changed desk SHALL give a new branch and PR. */
    :>> method = VerificationMethod::test; :>> verifiedBy = ("VER-07"); :>> group = "tools";
  }

  /* ---------- Cleanups and SysMLEdge 0.13.0 alignment (owner decision, 2026-12-19); added after #7 and #8 merged ---------- */
  requirement <'INK-R37'> ReleasePull : InkReq {
    doc /* desk_pull MAY take a release written Name@Letter; the stamp SHALL then carry release: and the commit and PR SHALL name it. When the desk export holds a sharing ticket file (.sysmledge/desk-access.json), desk_pull SHALL write it to disk after the commit, never stage it, and SHALL never print, log, return or commit its text. */
    :>> method = VerificationMethod::test; :>> verifiedBy = ("VER-07"); :>> group = "tools";
  }
  requirement <'INK-R38'> DeskCallGuard : InkReq {
    doc /* desk_call SHALL check its allowlist before it connects to a desk. It SHALL retry the desk's temporarily_unavailable up to three times with backoff (0.5 s, 1.5 s, 4 s). */
    :>> method = VerificationMethod::test; :>> verifiedBy = ("VER-03"); :>> group = "tools";
  }

  /* ---------- Datumleaf part and help (owner decision, 2026-12-21) ---------- */
  requirement <'INK-R39'> DatumleafPart : InkReq {
    doc /* inkmiragian SHALL include a Datumleaf adapter as a product part beside the SysMLEdge adapter, reaching the public Datumleaf MCP at https://datumleaf.inkmirage.xyz/mcp. */
    doc /* Reason: owner decision 2026-12-21, Datumleaf is a part in inkmiragian. */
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
      doc /* Reason: graph capability is top priority (owner decision); an earlier desk proposal found these four read-only tools refused notReadOnly. */
    }
    :>> method = VerificationMethod::test; :>> verifiedBy = ("VER-16"); :>> group = "adapters";
  }
  requirement <'INK-R41'> HelpFlag : InkReq {
    doc /* inkmiragian --help, -h and help, at the top level and after any command or subcommand, SHALL print the usage text and exit 0. */
    doc /* Reason: owner decision 2026-12-21, write help; 0.1.0 answered --help with "--help needs a value" and exit 2. */
    requirement helpStdout : InkReq {
      doc /* Help text SHALL go to stdout. */
    }
    requirement usageUnchanged : InkReq {
      doc /* A missing or unknown command without a help flag SHALL keep exit 2 (INK-R26). */
    }
    :>> method = VerificationMethod::test; :>> verifiedBy = ("VER-17"); :>> group = "cli";
  }


  /* ---------- Datumleaf argument errors and visual Atelier desk (owner decision, 2026-12-28) ---------- */
  requirement <'INK-R42'> DatumleafArgumentErrors : InkReq {
    doc /* When Datumleaf returns an argument error, desk_call SHALL pass the error message through as an invalidArguments refusal instead of reporting "unreadable reply". */
    doc /* Reason: an exam from an earlier desk proposal found get_history and explain_discrepancy argument errors were masked as "unreadable reply" when the MCP error reply was not JSON. */
    requirement noMasking : InkReq {
      doc /* A non-JSON error reply from Datumleaf SHALL surface the desk's error text, redacted for credentials (INK-R17), rather than a generic parse failure. */
    }
    :>> method = VerificationMethod::test; :>> verifiedBy = ("VER-18"); :>> group = "adapters";
  }
  requirement <'INK-R43'> AtelierViewCommand : InkReq {
    doc /* inkmiragian atelier view SHALL serve a local, loopback-only, read-only web page for humans showing an Atelier session as a graph. */
    doc /* Reason: owner decision 2026-12-28, a visual desk of Atelier for humans, with graph features as top priority (owner decision). */
    requirement loopbackOnly : InkReq {
      doc /* The local HTTP server SHALL bind 127.0.0.1 only and SHALL open no remote listener. */
    }
    requirement readOnlySurface : InkReq {
      doc /* The web page and its local HTTP server SHALL perform no writes to Atelier, SysMLEdge, Datumleaf or the local repo, accepting GET requests only. */
    }
    requirement noBrowserKeyExposure : InkReq {
      doc /* The web page, its local JSON endpoints and logs SHALL never expose the Atelier key, UserTicket, desk token or any credential (INK-R17). */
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
    doc /* The visual Atelier desk SHALL read an Atelier session using only Atelier changes and read, authenticating every Atelier call with the user's Atelier key and a read-only Atelier UserTicket. */
    doc /* Reason: non-shared Atelier sessions refuse ticketless calls with denied (no_ticket); keeping the view read-only requires only read access from the ticket. */
    requirement existingReadsOnly : InkReq {
      doc /* Graph view and score mode SHALL call only Atelier changes and read (no search for session listing, no per-row traverse, and no Atelier write tool); cross-desk staleness calls only desk_status and Datumleaf resolve_part and get_history. */
    }
    requirement keychainAtelierKey : InkReq {
      doc /* It SHALL read the user's own Atelier key from the OS keychain through KeyStore (INK-R16, INK-R17) and SHALL never accept a key in argv, a URL, a CLI flag or browser storage. */
    }
    requirement userTicketInput : InkReq {
      doc /* It SHALL read an Atelier UserTicket (read access only; the view stays read-only) from the OS keychain through KeyStore or from stdin, and SHALL never accept a ticket in argv, a URL, a CLI flag or browser storage. */
    }
    requirement ticketOnEveryCall : InkReq {
      doc /* It SHALL send the Atelier key and UserTicket on every Atelier MCP call; a missing ticket for a non-shared session SHALL refuse cleanly rather than retrying blindly. */
    }
    requirement ticketScrubbed : InkReq {
      doc /* The Atelier key, UserTicket and any Atelier credential shape (atb_, ato_, atc_, atk_) SHALL be scrubbed from every error message, HTTP response, HTML page, JSON endpoint and log. */
    }
    :>> method = VerificationMethod::test; :>> verifiedBy = ("VER-19", "VER-36"); :>> group = "atelier-view";
  }
  requirement <'INK-R47'> AtelierViewV1ScopeAndLater : InkReq {
    doc /* v1 of inkmiragian atelier view SHALL be read-only and single-session; editing, multi-session merge, live WebSocket push, typed Atelier link writes and SysMLEdge model diff overlays are LATER (out of v1). */
    doc /* Reason: keep v1 small and verifiable on existing read tools before adding write paths or streaming. */
    :>> method = VerificationMethod::inspection; :>> verifiedBy = ("VER-20"); :>> group = "atelier-view";
  }

  /* ---------- Build and release ---------- */
  requirement <'INK-R34'> Packaging : InkReq {
    doc /* systemiragian SHALL be implemented in Rust and shipped as one self-contained binary per operating system for Windows, macOS and Linux, needing no Node or other language runtime on the user's PC; the MCP server SHALL remain stdio. */
    requirement releaseTargets {
      doc /* The release binaries SHALL be built for x86_64-pc-windows-msvc and aarch64-pc-windows-msvc on Windows, x86_64-apple-darwin and aarch64-apple-darwin on macOS, and x86_64-unknown-linux-musl and aarch64-unknown-linux-musl on Linux. */
    }
    requirement staticLinking {
      doc /* Each release binary SHALL link its dependencies statically; a macOS binary MAY link the macOS system libraries dynamically, because macOS does not support fully static binaries. */
    }
    requirement distributionChannel {
      doc /* The Rust release binaries SHALL be published on the GitHub Releases of https://github.com/sysci-labs/systemiragian, which is their source, together with a sha256 checksum for each binary. */
    }
    requirement npmWrapper {
      doc /* From the first Rust release, the npm package systemiragian of INK-R111 SHALL be a thin wrapper that keeps the existing npm and npx install path, fetches the binary for the user's operating system and architecture from the GitHub Release of the same version, and verifies its sha256 checksum before installing or running it. */
      requirement refuseUnverified {
        doc /* When the sha256 checksum is missing or does not match, the npm wrapper SHALL refuse, discard the downloaded binary and neither install nor run it. */
      }
      requirement forwardCommands {
        doc /* The npm wrapper SHALL forward the systemiragian command and the inkmiragian CLI alias of INK-R113 to the verified binary, preserving arguments, standard input, standard output, standard error and exit codes. */
      }
      requirement legacyNpm {
        doc /* The final legacy inkmiragian npm package of INK-R121 SHALL remain version 0.5.0, deprecated, and pinned to systemiragian 0.5.0; it SHALL NOT be republished as the Rust wrapper, and users of that legacy package install or run the npm package systemiragian to receive the Rust release. */
      }
    }
    requirement firstRustRelease {
      doc /* The first Rust release SHALL be version 0.6.0 and SHALL ship unsigned binaries with their sha256 checksums. */
    }
    requirement fullReleaseGate {
      doc /* Version 1.0.0 SHALL be reserved for a Rust release that has reached full parity with the Node release, including schematic_digest (INK-R58, INK-R142), and whose release binaries are signed on Windows and signed and notarized on macOS. */
      doc /* Reason: The owner decides the cost of signing and notarization when the 1.0.0 release is prepared. */
    }
    requirement nodeUntilParity {
      doc /* The Node release SHALL stay available while the Rust port proceeds, and SHALL remain the supported path for schematic digests until the Rust schematic reader passes parity (INK-R58). */
    }
    doc /* Reason: Owner view that a Rust implementation is a good idea. Rust gives one binary per operating system with no runtime to install. The earlier text required TypeScript on Node 22 or newer, published for npx, the official MCP SDK for stdio, and reuse of the SysMLEdge client core where the licence allows (open question OQ-3); the stdio MCP surface stays (INK-R02). */
    :>> method = VerificationMethod::inspection; :>> verifiedBy = ("VER-01", "VER-116", "VER-117"); :>> group = "release";
  }
  requirement <'INK-R35'> ExamG : InkReq {
    doc /* No release before sandbox exam G passes with evidence in evidence/G.txt, on a loopback sandbox with throwaway keys and a local bare remote. */
    :>> method = VerificationMethod::test; :>> verifiedBy = ("VER-02", "VER-03", "VER-04", "VER-05", "VER-06", "VER-07", "VER-08", "VER-09", "VER-10", "VER-12", "VER-13", "VER-14", "VER-15"); :>> group = "release";
  }
  requirement <'INK-R36'> ModelFirst : InkReq {
    doc /* systemiragian shall let the user and agents develop changes to the project from a good model with appropriate algorithms, realised as good code that matches the model, as shown by desk_diff and stamp_verify, passes its checks before review, and stays simple to read. */
    requirement previousBehaviour {
      doc /* Product code SHALL trace to an INK-R id; a change to behaviour starts with a change to this model. */
    }
    doc /* Reason: Derived from inkmirage-platform@915953049ac9a1c95190e829846f5c24287cefaf SM-R-8 performWell, a requirement of the platform under SM-R-1. Model changes come first and code traces to requirements (INK-R36). desk_diff (INK-R07), desk_status (INK-R06) and stamp_verify (INK-R10, INK-R19) show whether local files match the desk model; existing requirement verifications and the release exam (INK-R35) check the code. */
    :>> method = VerificationMethod::inspection; :>> verifiedBy = ("VER-01", "VER-110"); :>> group = "release";
  }

  /* ---------- Schematic digest into MemNet (owner decision, 2026-12-29) ---------- */
  requirement <'INK-R48'> SchematicDigestTool : InkReq {
    doc /* systemiragian shall let agents receive compact, graph-shaped context by default from its digest and desk tools, as digest summaries, diffs and graph slices that name the relevant nodes and their relations, instead of whole files or histories. */
    requirement previousBehaviour {
      doc /* inkmiragian SHALL offer schematic_digest as its seventh MCP tool, and inkmiragian schematic digest <file> as the CLI command with the same result, reading an Autodesk Fusion / Eagle schematic (.sch XML) into a MemNet circuit graph. */
    }
    doc /* The Rust build reads schematics with its own Rust reader and reproduces the result of the schematic-digest package (INK-R58). */
    doc /* Reason: owner idea relayed 2026-12-29, edit the circuit in the knowledge graph, then project it as an Endleaf circuits document; owner decision places it inside inkmiragian. */
    doc /* Reason: Derived from inkmirage-platform@d909f319 SM-R-9, a requirement of the platform under SM-R-1. Existing compact outputs: schematic digest counts and warnings (INK-R48, INK-R58), mechanism graphs without raw CAD geometry (INK-R78, INK-R81), circuit graphs and netlist differences (INK-R89, INK-R92, INK-R93), desk status and diffs (INK-R06, INK-R07), and compact refusals (INK-R27). desk_pull still writes the requested desk files to the user's project (INK-R08); the Rust schematic_digest reproduces the compact result of the schematic-digest package (INK-R58). */
    requirement inputs : InkReq {
      doc /* schematic_digest SHALL take file, doc, optional session, dryRun (default true) and prune (default false), and SHALL read and write MemNet only through the Copperleaf desk adapter, which owns schematic digests, with the user's own Copperleaf credential (INK-R83). The former servePort input and --port flag of schematic_digest and systemiragian schematic digest are removed. */
    }
    requirement dryRunOption : InkReq {
      doc /* With dryRun true, schematic_digest SHALL parse the file and return counts, warnings and the source sha256, and SHALL NOT connect to MemNet. */
    }
    requirement sessionRequired : InkReq {
      doc /* With dryRun false and no session given, the Rust schematic reader SHALL reuse the session stored for this doc, or open one on the user's MemNet through the Copperleaf desk adapter (INK-R83); the sessionRequired refusal then applies only when that session cannot be opened. */
    }
    requirement noSessionLifecycle : InkReq {
      doc /* schematic_digest SHALL NOT close a MemNet session; the Rust schematic reader MAY open its session with the circuit SCHEMA map and MAY opt that session into raised rows. */
    }
    requirement missingLabels : InkReq {
      doc /* When the target session lacks a circuit node label, schematic_digest SHALL refuse and return the SCHEMA map lines to use, writing nothing. */
    }
    requirement xmlGuards : InkReq {
      doc /* The XML reader SHALL resolve no DTD and no external entity, SHALL cap the file size, and SHALL refuse a non-XML or pre-version-6 .sch file with a code. */
    }
    :>> method = VerificationMethod::test; :>> verifiedBy = ("VER-21", "VER-22", "VER-107"); :>> group = "schematic-digest";
  }

  requirement <'INK-R49'> LocalMemNetServeWrite : InkReq {
    doc /* Originally moved to the schematic-digest package, requirement SD-R03 of its model. The Rust build SHALL write schematic digests to the user's MemNet only through the Copperleaf desk adapter; Copperleaf SHALL write the digest straight into its working graph, not as a proposal and without a Save, and while Copperleaf is unavailable the write SHALL refuse with copperleafFaceUnavailable and write nothing (INK-R58, INK-R83, INK-R148). */
    :>> method = VerificationMethod::test; :>> verifiedBy = ("VER-22"); :>> group = "schematic-digest";
  }

  requirement <'INK-R50'> SchematicGraphSchema : InkReq {
    doc /* Originally moved to the schematic-digest package, requirement SD-R04 of its model. The Rust build SHALL implement this behaviour itself in Rust, without spawning Node; the Rust schematic reader must pass parity before it is offered to users (INK-R58), and SHALL use only the Copperleaf desk adapter for MemNet access (INK-R83). */
    :>> method = VerificationMethod::test; :>> verifiedBy = ("VER-21"); :>> group = "schematic-digest";
  }

  requirement <'INK-R51'> SchematicReimportIdempotent : InkReq {
    doc /* Originally moved to the schematic-digest package, requirement SD-R05 of its model. The Rust build SHALL implement this behaviour itself in Rust, without spawning Node; the Rust schematic reader must pass parity before it is offered to users (INK-R58), and SHALL use only the Copperleaf desk adapter for MemNet access (INK-R83). */
    :>> method = VerificationMethod::test; :>> verifiedBy = ("VER-22"); :>> group = "schematic-digest";
  }

  requirement <'INK-R52'> SchematicNoGeometry : InkReq {
    doc /* Originally moved to the schematic-digest package, requirement SD-R06 of its model. The Rust build SHALL implement this behaviour itself in Rust, without spawning Node; the Rust schematic reader must pass parity before it is offered to users (INK-R58), and SHALL use only the Copperleaf desk adapter for MemNet access (INK-R83). */
    :>> method = VerificationMethod::test; :>> verifiedBy = ("VER-21"); :>> group = "schematic-digest";
  }

  requirement <'INK-R53'> SchematicCoverage : InkReq {
    doc /* Originally moved to the schematic-digest package, requirement SD-R07 of its model. The Rust build SHALL implement this behaviour itself in Rust, without spawning Node; the Rust schematic reader must pass parity before it is offered to users (INK-R58), and SHALL use only the Copperleaf desk adapter for MemNet access (INK-R83). */
    :>> method = VerificationMethod::test; :>> verifiedBy = ("VER-21"); :>> group = "schematic-digest";
  }

  requirement <'INK-R54'> SchematicFixturePrivacy : InkReq {
    doc /* Originally moved to the schematic-digest package, requirement SD-R08 of its model. The Rust build SHALL implement this behaviour itself in Rust, without spawning Node; the Rust schematic reader must pass parity before it is offered to users (INK-R58), and SHALL use only the Copperleaf desk adapter for MemNet access (INK-R83). */
    :>> method = VerificationMethod::test; :>> verifiedBy = ("VER-21"); :>> group = "schematic-digest";
  }

  requirement <'INK-R55'> SchematicRaisedRowCap : InkReq {
    doc /* Originally moved to the schematic-digest package, requirement SD-R09 of its model. The Rust build SHALL implement this behaviour itself in Rust, without spawning Node; the Rust schematic reader must pass parity before it is offered to users (INK-R58), and SHALL use only the Copperleaf desk adapter for MemNet access (INK-R83). */
    :>> method = VerificationMethod::test; :>> verifiedBy = ("VER-23"); :>> group = "schematic-digest";
  }

  requirement <'INK-R56'> LocalMemNetLifecycle : InkReq {
    doc /* Originally moved to the schematic-digest package, requirement SD-R10 of its model. The Rust build SHALL NOT start, stop or configure a memnet serve and SHALL reach the user's MemNet only through the owning desk's adapter (INK-R58, INK-R83). */
    :>> method = VerificationMethod::test; :>> verifiedBy = ("VER-24"); :>> group = "schematic-digest";
  }

  requirement <'INK-R57'> SchematicSessionReuse : InkReq {
    doc /* Originally moved to the schematic-digest package, requirement SD-R11 of its model. The Rust build SHALL implement this behaviour itself in Rust, without spawning Node; the Rust schematic reader must pass parity before it is offered to users (INK-R58), and SHALL use only the Copperleaf desk adapter for MemNet access (INK-R83). */
    :>> method = VerificationMethod::test; :>> verifiedBy = ("VER-25"); :>> group = "schematic-digest";
  }

  requirement <'INK-R58'> SchematicDigestDependency : InkReq {
    doc /* The Rust build of systemiragian SHALL port the schematic reader of the schematic-digest package to Rust and SHALL implement schematic_digest and systemiragian schematic digest with that Rust reader. */
    doc /* Reason: the schematic digester is defined by its own public package, whose results are the reference for the Rust reader. One self-contained Rust binary needs no Node runtime. */
    requirement neverSpawnNode {
      doc /* The Rust build SHALL NOT spawn Node, depend on Node or fall back to the Node release for schematic_digest or any other operation. */
    }
    requirement transitionRefusal {
      doc /* Until the Rust schematic reader passes the parity verification of INK-R142, the Node release SHALL remain the supported path for schematic digests, and the Rust build SHALL refuse both schematic_digest and systemiragian schematic digest, in dry runs and writes, with the refusal code notYetPorted and a message telling the user to use the Node release, without reading or writing MemNet. */
    }
    requirement sameInterface : InkReq {
      doc /* After the Rust schematic reader passes parity, schematic_digest SHALL keep its input and result unchanged, including rowCap, except for the desk-only MemNet exception of INK-R142, and SHALL return the same result as the schematic-digest package. */
    }
    requirement passRefusals : InkReq {
      doc /* After the Rust schematic reader passes parity, schematic_digest SHALL return the same refusal codes and messages as the schematic-digest package, except for the desk-only MemNet exception of INK-R142. */
    }
    requirement noOwnServe : InkReq {
      doc /* systemiragian SHALL NOT start, stop or configure a memnet serve, and SHALL NOT offer memnet up, down or status. systemiragian SHALL reach the user's MemNet only through the owning desk's adapter (INK-R83). */
    }
    requirement sessionState : InkReq {
      doc /* The Rust schematic reader SHALL reuse the existing schematic session state kept per document by the schematic-digest package, in the same format, so that sessions recorded by the Node release remain usable. */
    }
    :>> method = VerificationMethod::test; :>> verifiedBy = ("VER-26", "VER-115"); :>> group = "schematic-digest";
  }

  /* ---------- Atelier score mode (S1 full score, owner pick 2026-12-29) ---------- */
  requirement <'INK-R59'> AtelierScoreMode : InkReq {
    doc /* inkmiragian atelier view SHALL offer a score mode for one Atelier session that draws each symphony in that session as a musical score rebuilt from the session's rows. */
    doc /* Reason: the owner chose the full-score view, which reads the symphony structure from Atelier rows; one session keeps v1 inside INK-R47. */
    requirement scoreRows : InkReq {
      doc /* The rebuild SHALL read the symphony's ask row, its plan rows (movement list and boundary lines), its task rows with their depends-on edges, and its test-gate, blocker, escalate, move, review, digest, progress and close rows. */
    }
    requirement markRows : InkReq {
      doc /* The rebuild SHALL also read the symphony's steer, replan, handoff and stop rows, and show each as a mark on the score. */
    }
    requirement replanShown : InkReq {
      doc /* A replan or re-cut SHALL be shown on the score at the movement and parts it names. */
    }
    requirement moveMark : InkReq {
      doc /* A move row SHALL be shown as a mark on the note of the part it names, recording the model step change written before that launch. */
    }
    requirement reviewKinds : InkReq {
      doc /* A review row SHALL be read by its scope as the score check, a named boundary review, or the final combined review. */
    }
    requirement digestAcceptance : InkReq {
      doc /* A digest row SHALL be shown as the conductor's acceptance of its movement. */
    }
    requirement symphonyGrouping : InkReq {
      doc /* A row SHALL belong to the symphony reached from its ask row by part-of links. */
    }
    requirement graphKept : InkReq {
      doc /* The existing graph view of INK-R44 SHALL stay available beside score mode. */
    }
    :>> method = VerificationMethod::test; :>> verifiedBy = ("VER-27"); :>> group = "atelier-view";
  }

  requirement <'INK-R60'> AtelierScoreLayout : InkReq {
    doc /* Score mode SHALL lay out each symphony so that its structure can be read as a score, stated here as what is shown and not as pixel detail. */
    doc /* Reason: the score is only honest if every visual element maps to a row or a link in the session. */
    requirement measures : InkReq {
      doc /* Movements SHALL appear as measures in order, starting with Movement 0. */
    }
    requirement staves : InkReq {
      doc /* There SHALL be one staff for each role and one staff for each performer part. */
    }
    requirement noteStates : InkReq {
      doc /* Each task note SHALL carry one state: waiting, playing, done, blocker or escalate. */
      requirement recordedState : InkReq {
        doc /* A task note whose part has a done, blocker or escalate row SHALL show the state of the latest such row for that part. */
      }
      requirement playingInferred : InkReq {
        doc /* A task note whose part belongs to the current movement named by the symphony's latest progress row, and whose part has no done or blocker row yet, SHALL be playing. */
        doc /* Reason: no Atelier row records a launch, so playing is inferred from the plan (owner decision). */
      }
      requirement playingLabel : InkReq {
        doc /* Score mode SHALL label each playing note as inferred from the current movement. */
      }
      requirement laterWaiting : InkReq {
        doc /* A task note whose part belongs to a movement later than the current movement SHALL be waiting. */
      }
      requirement earlierOpen : InkReq {
        doc /* A task note whose part belongs to a movement earlier than the current movement, and whose part has no done, blocker or escalate row, SHALL be waiting. */
      }
      requirement noProgressRow : InkReq {
        doc /* When the symphony has no progress row, no task note SHALL be playing. */
      }
      requirement moveNoState : InkReq {
        doc /* A move row SHALL NOT change a task note's state. */
      }
    }
    requirement testGateMarks : InkReq {
      doc /* A test-gate row SHALL appear as a mark on the note of the part it checks. */
    }
    requirement dependsLinks : InkReq {
      doc /* Each depends-on edge SHALL be drawn as a link from the depended-on note to the dependent note. */
    }
    requirement boundaryResult : InkReq {
      doc /* Each named boundary SHALL show the result of its boundary review, or show that no review is recorded yet. */
    }
    requirement heldConsumers : InkReq {
      doc /* Each consumer held by a named boundary SHALL be marked held until that boundary's review passes. */
    }
    requirement nowMarker : InkReq {
      doc /* A now marker SHALL be placed from the symphony's progress row. */
    }
    requirement progressCounts : InkReq {
      doc /* The counts shown beside the now marker SHALL come from the symphony's progress row. */
    }
    requirement progressMismatch : InkReq {
      doc /* When the progress row's done or blocked count disagrees with the counts recomputed from the symphony's task, done and blocker rows, taking the latest done or blocker row per part, score mode SHALL show both counts and flag the mismatch. */
    }
    requirement closeEnds : InkReq {
      doc /* The close row SHALL end the score in the End column, displaying closed only when closed or merged and awaiting merge when pending (INK-R72). */
    }
    requirement soloLine : InkReq {
      doc /* A solo job (its ask, task and done rows) SHALL appear as one compact line. */
    }
    :>> method = VerificationMethod::test; :>> verifiedBy = ("VER-27", "VER-28", "VER-29", "VER-30", "VER-35"); :>> group = "atelier-view";
  }

  requirement <'INK-R61'> AtelierScoreNeedsYou : InkReq {
    doc /* Score mode SHALL show a Needs you line listing the owner-gated items found in the session's rows. */
    doc /* Reason: the owner reads on a phone and needs the items waiting on him without reading the whole score. */
    requirement pendingClose : InkReq {
      doc /* The Needs you line SHALL list a symphony whose close is written and waits for the owner's merge. */
    }
    requirement ownerBlocker : InkReq {
      doc /* The Needs you line SHALL list a blocker reported to the owner. */
    }
    requirement saveWaiting : InkReq {
      doc /* The Needs you line SHALL list a model Save that waits for the owner. */
    }
    :>> method = VerificationMethod::test; :>> verifiedBy = ("VER-27"); :>> group = "atelier-view";
  }

  requirement <'INK-R62'> AtelierScorePhone : InkReq {
    doc /* On a narrow viewport, score mode SHALL break the score into stacked systems. */
    doc /* Reason: the owner reads the desk on a phone. */
    requirement jumpChips : InkReq {
      doc /* On a narrow viewport, score mode SHALL show movement jump chips that move to the chosen movement. */
    }
    :>> method = VerificationMethod::test; :>> verifiedBy = ("VER-31"); :>> group = "atelier-view";
  }

  requirement <'INK-R63'> AtelierScorePolling : InkReq {
    doc /* The local page SHALL refresh score mode by periodic GET polling of the local server. */
    doc /* Reason: live push stays LATER under INK-R47. */
    :>> method = VerificationMethod::test; :>> verifiedBy = ("VER-32"); :>> group = "atelier-view";
  }

  requirement <'INK-R64'> AtelierScoreUnplaced : InkReq {
    doc /* A row whose data needed for placement is missing or malformed SHALL be shown as unplaced, with the reason. */
    doc /* Reason: a guessed position would show a symphony that the rows do not record. */
    requirement noGuess : InkReq {
      doc /* Score mode SHALL NOT guess a movement, part, dependency or state that the rows do not state, other than the playing state inferred and labelled under INK-R60. */
    }
    requirement unknownKind : InkReq {
      doc /* A row whose kind score mode does not read SHALL be shown as unplaced, with its kind as the reason. */
    }
    requirement noInventedMovement : InkReq {
      doc /* Score mode SHALL NOT invent a movement that no plan row lists. */
    }
    :>> method = VerificationMethod::test; :>> verifiedBy = ("VER-27"); :>> group = "atelier-view";
  }

  requirement <'INK-R65'> AtelierScoreSameConstraints : InkReq {
    doc /* Score mode SHALL keep the loopback-only, read-only and GET-only limits of INK-R43. */
    doc /* Reason: the score is a new drawing of the same read-only session, not a new surface. */
    requirement scoreReadsOnly : InkReq {
      doc /* Score mode SHALL build from only the existing read tools named in INK-R46. */
    }
    requirement scoreNoKey : InkReq {
      doc /* Score mode SHALL keep the Atelier key, UserTicket and every credential out of the browser, as INK-R43 and INK-R46 require. */
    }
    requirement scoreLaterKept : InkReq {
      doc /* Multi-session view and live push SHALL stay LATER, as INK-R47 states. */
    }
    :>> method = VerificationMethod::test; :>> verifiedBy = ("VER-32"); :>> group = "atelier-view";
  }

  requirement <'INK-R66'> AtelierGraphFullPaging : InkReq {
    doc /* Graph view SHALL page Atelier changes with limit 100, following more and next until every row in the session is listed, and SHALL flag the snapshot as partial if a cap stops loading early. */
    doc /* Reason: Atelier changes defaults to 25 oldest-first rows and search caps at 25, so an unpaged call silently hides newer rows. */
    requirement changesPaging : InkReq {
      doc /* Graph view SHALL call Atelier changes with limit 100 and follow more and next until no further pages remain or a safety cap is reached. */
    }
    requirement noUnboundedSearch : InkReq {
      doc /* Graph view SHALL NOT rely on Atelier search to list session rows, and any auxiliary search call SHALL NOT request a limit above 25. */
    }
    requirement partialFlag : InkReq {
      doc /* When a safety cap stops paging early, AtelierGraphSnapshot SHALL set partial to true with a partialReason displayed to the user. */
    }
    :>> method = VerificationMethod::test; :>> verifiedBy = ("VER-37"); :>> group = "atelier-view";
  }

  requirement <'INK-R67'> AtelierIncrementalRefresh : InkReq {
    doc /* Periodic refresh of graph view and score mode SHALL be incremental, polling Atelier changes since the last seen revision and reading only changed rows, and SHALL pause polling while the browser tab is hidden. */
    doc /* Reason: re-reading every row on each refresh multiplies call volume with session size; Atelier's one-call projection returns derived summary cards without row text, links, marks, cross-desk refs or unplaced rows, so incremental changes plus read is the read-only row-level path. */
    requirement keepLastRev : InkReq {
      doc /* The local server SHALL retain the last session revision seen and a per-session row cache, and on refresh SHALL call Atelier changes with since set to that revision (limit 100, following more and next). */
    }
    requirement readOnlyChanged : InkReq {
      doc /* On refresh, the local server SHALL call Atelier read only for handles reported as created or updated since the last revision (at most 10 handles per call) and SHALL make zero read calls when changes reports no changed rows. */
    }
    requirement pauseWhenHidden : InkReq {
      doc /* The local web page SHALL pause periodic GET polling while the browser tab is hidden and SHALL resume polling when the tab becomes visible again. */
    }
    :>> method = VerificationMethod::test; :>> verifiedBy = ("VER-38"); :>> group = "atelier-view";
  }

  requirement <'INK-R68'> AtelierRefusalHandling : InkReq {
    doc /* The Atelier adapter and local view SHALL map Atelier refusal codes and apply the stop, backoff or re-list policy for each code, displaying the refusal code and nextAction to the user. */
    doc /* Reason: treating every non-401 refusal as a generic error hides recovery hints and causes runaway polling on terminal or rate-limited failures. */
    requirement mapRefusalEnvelope : InkReq {
      doc /* The adapter SHALL parse Atelier refusal envelopes for access_ended, ticket_expired, rate_limited, unavailable, handle_invalid, too_large and denied, preserving code, reason and nextAction with credentials scrubbed. */
    }
    requirement stopOnTerminal : InkReq {
      doc /* On denied, access_ended or ticket_expired, the view SHALL stop periodic polling immediately and display the refusal code and nextAction. */
    }
    requirement backoffOnTransient : InkReq {
      doc /* On rate_limited or unavailable, the view SHALL back off periodic polling and display the refusal code and nextAction. */
    }
    requirement relistOnInvalidHandle : InkReq {
      doc /* On handle_invalid during read, the local server SHALL re-list the session via changes once to obtain fresh handles before retrying read, and if handle_invalid persists SHALL surface the refusal code and nextAction. */
    }
    requirement surfaceTooLarge : InkReq {
      doc /* On too_large, the local server SHALL surface the refusal code and nextAction while keeping each read call at or below 10 handles. */
    }
    :>> method = VerificationMethod::test; :>> verifiedBy = ("VER-39"); :>> group = "atelier-view";
  }

  requirement <'INK-R69'> AtelierTombstonesAndReadLinks : InkReq {
    doc /* Graph view and score mode SHALL filter out tombstoned rows and SHALL build Atelier row edges from the links returned by Atelier read rather than calling traverse per row. */
    doc /* Reason: Atelier changes marks deletions with op "tombstoned" and Atelier read already returns each row's links, so per-row traverse calls are redundant and tombstoned rows must not be drawn. */
    requirement filterTombstoned : InkReq {
      doc /* Both graph view and score mode SHALL exclude rows with op "tombstoned" and SHALL remove a previously cached row when a later changes delta reports op "tombstoned". */
    }
    requirement linksFromRead : InkReq {
      doc /* Graph view SHALL build atelierLink edges from the links returned by Atelier read and SHALL NOT call Atelier traverse per row. */
    }
    :>> method = VerificationMethod::test; :>> verifiedBy = ("VER-40"); :>> group = "atelier-view";
  }

  /* ---------- Atelier view GUI polish (INK-R70 to INK-R77) ---------- */

  requirement <'INK-R70'> AtelierScoreConciseText : InkReq {
    doc /* Score mode SHALL render each note, mark and Needs-you item as one short human-readable line while keeping the full raw row text available on demand. */
    doc /* Reason: owner decision 2026-12-30; raw pipe-delimited row payloads clutter the score and slow scanning on both desktop and phone. */
    requirement oneLineSummary : InkReq {
      doc /* Each rendered note, mark and Needs-you item SHALL show its state or kind plus a concise human summary of at most 100 characters, stripped of raw pipe-delimited key-value boilerplate and repeated symphony or kind prefixes. */
    }
    requirement rawOnDemand : InkReq {
      doc /* The full raw Atelier row text for each note, mark and Needs-you item SHALL remain accessible on demand via hover tooltip or tap/click disclosure without cluttering the score at rest. */
    }
    :>> method = VerificationMethod::test; :>> verifiedBy = ("VER-41"); :>> group = "atelier-view";
  }

  requirement <'INK-R71'> AtelierScoreMovementHeader : InkReq {
    doc /* The score symphony header SHALL display the current movement against the total movement count from the plan. */
    doc /* Reason: using the highest zero-based movement index under-reports a 3-movement symphony (M0 to M2) as "of 2". */
    requirement headerMovementCount : InkReq {
      doc /* The symphony header SHALL display "Movement i of n" where n equals movementCount (the total number of movements in the plan, never the last zero-based index) and i is the 1-based ordinal of the current movement with 1 <= i <= n. */
    }
    :>> method = VerificationMethod::test; :>> verifiedBy = ("VER-42"); :>> group = "atelier-view";
  }

  requirement <'INK-R72'> AtelierScoreCloseState : InkReq {
    doc /* Score mode SHALL distinguish a pending merge from a closed symphony in both the symphony header and the End column. */
    doc /* Reason: labelling a symphony closed while its PR is still pending merge misleads the owner about what remains open. */
    requirement closedOnlyWhenMerged : InkReq {
      doc /* A symphony header and its End column SHALL display closed only when the close row records a closed or merged outcome without a pending status. */
    }
    requirement awaitingMergeWhenPending : InkReq {
      doc /* When a close row records a pending PR or ready-to-merge state, the symphony header and End column SHALL display awaiting merge (and not closed) and the symphony SHALL remain listed under Needs you. */
    }
    requirement openWhenNoClose : InkReq {
      doc /* When a symphony has no close row, neither closed nor awaiting merge SHALL be displayed. */
    }
    :>> method = VerificationMethod::test; :>> verifiedBy = ("VER-42"); :>> group = "atelier-view";
  }

  requirement <'INK-R73'> AtelierScoreViewportFit : InkReq {
    doc /* Score mode SHALL fit both phone (390px) and desktop (1440px) viewports without horizontal overflow or element collisions, and SHALL keep dependency cues clear on narrow viewports. */
    doc /* Reason: on desktop the score overflowed 1440px hiding Movement 2 and End, while on phone the now badge overlapped counts and marks collided with state text. */
    requirement noHorizontalOverflow : InkReq {
      doc /* Score mode (/score) SHALL render with zero horizontal document overflow (scrollWidth <= clientWidth) at both 390px phone and 1440px desktop viewports. */
    }
    requirement desktopFit : InkReq {
      doc /* At a 1440px desktop viewport, the current movement and End column SHALL be visible without sideways scrolling, by compressing measure columns, collapsing completed movements into expandable summaries or wrapping measures into stacked systems. */
    }
    requirement phoneNoCollisions : InkReq {
      doc /* At a 390px phone viewport, the now badge and progress counts SHALL sit in separate non-overlapping slots, and note state labels and adjacent marks SHALL maintain at least 6px separation or stack cleanly with zero bounding-box overlap. */
    }
    requirement phoneDependsCue : InkReq {
      doc /* On narrow viewports where cross-system SVG curves are omitted, each depends-on edge SHALL render as a distinct visual indicator (such as a directional badge or inline connector cue) separated from the note summary, and activating it SHALL highlight or jump to the depended-on part. */
    }
    :>> method = VerificationMethod::test; :>> verifiedBy = ("VER-43"); :>> group = "atelier-view";
  }

  requirement <'INK-R74'> AtelierViewNavigationAndContrast : InkReq {
    doc /* The Atelier view SHALL provide clear segmented navigation between views and symphonies and SHALL maintain WCAG AA text contrast over subordinate staff lines. */
    doc /* Reason: plain underlined links blur view switching with body text, and bright staff lines reduce legibility on dark surfaces. */
    requirement segmentedTabs : InkReq {
      doc /* View switches (Score, Graph) and symphony or solo selectors SHALL render as a segmented control or pill tab bar with a distinct active state rather than plain underlined links. */
    }
    requirement staffAndTextContrast : InkReq {
      doc /* Background staff lines SHALL remain visually subordinate so all note, mark, header and Needs-you foreground text meets at least WCAG AA 4.5:1 contrast against its effective background. */
    }
    :>> method = VerificationMethod::test; :>> verifiedBy = ("VER-44"); :>> group = "atelier-view";
  }

  requirement <'INK-R75'> AtelierGraphTwoDimensionalLayout : InkReq {
    doc /* Graph view (/) SHALL lay out session nodes in two dimensions so edges are distinguishable and SHALL highlight depends-on edges. */
    doc /* Reason: placing every row node in a single vertical column stacks all edges onto one line and defeats graph reading. */
    requirement nonCollinearLayout : InkReq {
      doc /* Graph view SHALL position nodes in a two-dimensional layout grouped by movement or node kind (layered or collision-separated force layout) so multi-node graphs spread across both axes and edges are visually distinguishable via routed or curved paths. */
    }
    requirement dependsOnHighlight : InkReq {
      doc /* depends-on edges SHALL be visually highlighted distinctly from other atelierLink edges by stroke color or style and named in the legend. */
    }
    :>> method = VerificationMethod::test; :>> verifiedBy = ("VER-45"); :>> group = "atelier-view";
  }

  requirement <'INK-R76'> AtelierGraphNodeLabels : InkReq {
    doc /* Graph view SHALL label each node with its kind shown once as a compact chip plus a meaningful human title. */
    doc /* Reason: repeating the kind prefix and truncating at ~30 characters hides which task or event each node represents. */
    requirement kindChipOnce : InkReq {
      doc /* Each graph node SHALL display its kind once as a compact chip paired with a meaningful human title extracted from the row, without repeating the kind prefix or truncating away the identifying title. */
    }
    requirement rawInInspector : InkReq {
      doc /* Selecting a graph node SHALL display its full raw row text and metadata in the detail inspector. */
    }
    :>> method = VerificationMethod::test; :>> verifiedBy = ("VER-46"); :>> group = "atelier-view";
  }

  requirement <'INK-R77'> AtelierGraphResponsivePhone : InkReq {
    doc /* Graph view (/) SHALL adapt cleanly to a 390px phone viewport without horizontal overflow, clipped legend items or an occluding detail pane. */
    doc /* Reason: at 390px the header wrapped poorly, the legend clipped past 390px (417px document width) and the detail pane covered the graph. */
    requirement graphNoOverflow : InkReq {
      doc /* Graph view (/) SHALL render with zero horizontal document overflow (scrollWidth <= clientWidth) at both 390px phone and 1440px desktop viewports. */
    }
    requirement phoneHeaderAndLegend : InkReq {
      doc /* At a 390px phone viewport, the graph header and legend SHALL wrap or stack cleanly within 390px with zero clipped labels. */
    }
    requirement phoneInspectorNonOccluding : InkReq {
      doc /* At a 390px phone viewport, the node detail inspector SHALL NOT cover the graph canvas when no node is selected, opening on node tap as a dismissible bottom sheet or stacking below the graph. */
    }
    :>> method = VerificationMethod::test; :>> verifiedBy = ("VER-47"); :>> group = "atelier-view";
  }

  requirement <'INK-R139'> LocalValidatedResultsAndLessons : InkReq {
    subject client : InkmiragianInterfaces::McpToolSet;
    attribute requirementId : String = "INK-R139";
    doc /* systemiragian shall let the user store the validated results and lessons of each pass in their own MemNet graph on SysMLEdge and retrieve them unchanged at the start of every step of the next pass, together with the results and lessons of earlier passes. */
    doc /* Reason: Derived from inkmirage-platform@426cfa56 SM-R-6, a step of the platform root SM-R-1. Existing digests keep design graphs in the user's MemNet (INK-R48, INK-R49, INK-R78, INK-R83 and INK-R91), and graph_view reads that graph through each desk (INK-R108); none of those requirements keeps validated results and lessons or serves them to the next pass. In the Rust build, SysMLEdge owns the user's validated results and lessons, and systemiragian reads them and sends them as proposals only through the SysMLEdge desk adapter; while SysMLEdge is unavailable, the call refuses with sysmledgeFaceUnavailable and nothing is written. One desk keeps lessons from every pass together, and SysMLEdge is the general working-model desk; the Node release keeps them in the user's local MemNet. Credentials remain excluded (INK-R17). Lessons move between SysMLEdge and other desks only as INK-R140 states. */
    :>> method = InkmiragianInterfaces::VerificationMethod::test;
    :>> verifiedBy = ("VER-103");
    :>> group = "local-graph";
  }

  requirement <'INK-R140'> LessonTransferThroughDesks : InkReq {
    subject client : InkmiragianInterfaces::McpToolSet;
    attribute requirementId : String = "INK-R140";
    doc /* systemiragian shall let the user carry lessons between their lesson graph on SysMLEdge and their other online desks only through systemiragian and the desks' adapters, and shall never connect to MemNet or to the MemNet gateway directly. */
    doc /* Reason: Carries the lessons that INK-R139 stores through SysMLEdge. The shared MemNet gateway exists only inside the operator's private network and is never public, so a user's PC cannot reach it. Only the desks use that gateway; systemiragian uses the desks' public faces. The Node release carries lessons to and from the user's local MemNet. Derived from inkmirage-platform@426cfa56 SM-R-6, a step of the platform root SM-R-1. Only SysteMirage products reach the online MemNet, and each product keeps every user's data apart. Existing transport, credential and privacy rules apply (INK-R17, INK-R21, INK-R22, INK-R32, INK-R83). */
    requirement toDesk {
      doc /* systemiragian SHALL read the lesson through the SysMLEdge desk adapter and SHALL send that lesson to the chosen product desk only as a proposal through that destination desk's adapter, under the user's own desk key; the desk's saved graph SHALL change only when a human saves the proposal (INK-R12, INK-R85). Read-only products, including Datumleaf, SHALL remain read-only (INK-R40). */
    }
    requirement fromDesk {
      doc /* systemiragian SHALL read the user's own lessons from the chosen product desk through that desk's adapter and SHALL store the unchanged lessons as a proposal through the SysMLEdge desk adapter (INK-R139). */
    }
    requirement ownGraphCheck {
      doc /* Before sending a lesson from SysMLEdge or storing a lesson read from a product desk on SysMLEdge, systemiragian SHALL confirm through each desk involved that the graph is the user's own graph by the own-graph check of INK-R83. If the check fails, systemiragian SHALL refuse with a code and send no lesson or graph content to any desk and change no graph. While either desk's face is unavailable, the transfer SHALL refuse with that desk's code and write nothing. */
    }
    requirement noFallback {
      doc /* When the product desk is unavailable or refuses a lesson transfer, or answers with a redirect, systemiragian SHALL refuse with a code, SHALL write neither graph and SHALL NOT follow the redirect or fall back to another desk or to any direct connection to MemNet, the MemNet gateway or a MemNet engine. */
    }
    :>> method = InkmiragianInterfaces::VerificationMethod::test;
    :>> verifiedBy = ("VER-104");
    :>> group = "local-graph";
  }

  requirement <'INK-R141'> BoundedOperationPerformance : InkReq {
    subject client : InkmiragianInterfaces::McpToolSet;
    attribute requirementId : String = "INK-R141";
    doc /* systemiragian shall let the user and agents run digests, desk calls and local MemNet queries with bounded latency and bounded memory use, coming from a model-defined design with appropriate algorithms, with the Rust build starting cold in under 50 ms, completing warm calls in under 100 ms at p95 excluding network time, and using peak memory under 64 MB on the 200-sheet schematic fixture. */
    doc /* Reason: Derived from inkmirage-platform@915953049ac9a1c95190e829846f5c24287cefaf SM-R-8 performWell, a requirement of the platform under SM-R-1. Existing requirements describe retries and row caps (INK-R38, INK-R55, INK-R78, INK-R91) but set no latency or memory limit for these operations. Incremental refresh (INK-R67) and bounded responses (INK-R104) reduce the work of repeated reads. The Rust build limits are: cold start under 50 ms; warm calls under 100 ms at p95, excluding network time; peak memory under 64 MB. The reference input is the 200-sheet schematic fixture. */
    requirement modelDefinedAlgorithms {
      doc /* The performance of systemiragian SHALL come from a model-defined design with appropriate algorithms: bounded-complexity digest, diff and graph-slice algorithms, with no whole-file or whole-history scans where a graph query suffices. Each such algorithm and its complexity bound SHALL trace to this model before the code implements it. Digest SHALL run in O(n log n) time in the number n of input elements. Diff SHALL run in O((n+m) log(n+m)) time over the two element sets of sizes n and m, keyed by stable id. Graph slice SHALL run in O(V+E) time within the depth limit, where V and E are the nodes and edges within that depth; the existing maximum depth of 5 and the row caps of INK-R102 (150 rows per desk graph read and 500 rows per MemNet graph read) SHALL be hard stops. Memory use SHALL be linear in the input. */
    }
    requirement exceeded {
      doc /* When an operation reaches its latency limit or memory limit, systemiragian SHALL stop that operation and report a refusal or a clearly marked partial result, without saving to any online desk. */
    }
    :>> method = InkmiragianInterfaces::VerificationMethod::test;
    :>> verifiedBy = ("VER-111", "VER-112");
    :>> group = "performance";
  }


  /* ---------- Rust implementation parity ---------- */
  requirement <'INK-R142'> RustBehaviourParity : InkReq {
    subject client : InkmiragianInterfaces::McpToolSet;
    attribute requirementId : String = "INK-R142";
    doc /* The Rust build of systemiragian shall keep the behaviour and interfaces of the Node release unchanged for the user and for agents, with three named exceptions: reaching MemNet only through desks, the bridge additions, and the line pairing of desk_diff. */
    doc /* Reason: A change of implementation language must not change what users and agents see. The Node release stays supported until parity is shown (INK-R34). */
    requirement sameInterfaces {
      doc /* The Rust build SHALL keep the MCP tool names, input and result schemas and annotations, the CLI commands, flags, output and exit codes, the refusal codes, the digest output formats including digestSchemaVersion, the lesson bridge, the own-graph checks, credential redaction, the feedback tool and the human-gated Save rule unchanged from the Node release, except as the desk-only MemNet exception and the desk_diff line pairing exception below state. */
    }
    requirement sameTestCorpus {
      doc /* The Rust build SHALL pass the behavioural test corpus of the Node release, run as black-box tests against the built binary on every release target (INK-R34). */
    }
    requirement identicalDigestOutput {
      doc /* On the reference digest fixtures, the Rust build SHALL produce digest output byte-identical to the Node release, for schematic_digest, mechanism_digest, circuit_digest and graph_view JSON. */
    }
    requirement schematicTransition {
      doc /* From 0.6.0 until the Rust schematic reader passes parity, the Rust build SHALL refuse schematic_digest and systemiragian schematic digest with notYetPorted (INK-R58); these two interfaces SHALL reach full parity before 1.0.0. Parity checks of a Rust build before that point SHALL expect this refusal and SHALL apply the result comparison to every other interface. */
    }
    requirement deskOnlyMemNetException {
      doc /* Desk-only MemNet exception: the Node release talks to MemNet directly, whereas the Rust build reaches MemNet only through the owning desks' adapters and their public faces (INK-R83). The Rust build SHALL remove the servePort input of schematic_digest, its CLI --port flag, and the memnetEndpoint inputs of mechanism_digest and circuit_digest and their CLI --endpoint flag; it SHALL accept no MemNet address or separate MemNet credential. While the owning desk's face is unavailable, a MemNet read or write SHALL refuse with that desk's code and write nothing. Offline graph_view SHALL likewise refuse with that desk's code (INK-R108). The own-graph check SHALL be done through the owning desk. The owning desk SHALL write each non-dry digest straight into its working graph, without a proposal or a Save (INK-R148). */
      doc /* Reason: The shared MemNet gateway exists only inside the operator's private network and is never public, so a user's PC cannot reach it. Only the desks use that gateway; systemiragian uses the desks' public faces. Derived from inkmirage-platform@95fcc9ec58315c44e7fe9a9bef8b89039c1e1d63 SM-R-22, which requires every SysteMirage product and desk to reach MemNet only through the one shared MemNet gateway and forbids a private or per-product engine process. */
    }
    requirement bridgeAdditionsException {
      doc /* Bridge additions exception: the Rust build SHALL add the seven desk adapters and their refusal codes, desks_list entries for all seven product desks with their adapter status, graph reads and proposal staging on the generic adapter, the Datumleaf parts path and the Solidleaf return report (INK-R143 to INK-R164). Digest staging through the desk adapter: in the Rust build, digest staging goes only through the desk's adapter. While the Solidleaf adapter refuses with solidleafFaceUnavailable, mechanism_digest proposal staging SHALL refuse with solidleafFaceUnavailable; while the Copperleaf adapter refuses with copperleafFaceUnavailable, circuit_digest proposal staging SHALL refuse with copperleafFaceUnavailable. In both cases nothing SHALL be written to the desk or to MemNet, and the Rust build SHALL NOT stage the proposal through any other path or use another desk as a fallback. This differs from the Node release, which stages digest proposals to a linked face. These additions SHALL NOT change the behaviour of any existing interface except as this requirement and the desk-only MemNet exception state. */
    }
    requirement deskDiffLinePairingException {
      doc /* desk_diff line pairing exception: in the Rust build, desk_diff SHALL pair lines by stable id (INK-R141). When lines repeat inside replaced elements, the Rust build MAY print more diff lines than the LCS diff of the Node release. The content change SHALL be the same; only the line pairing differs, and every other part of the desk_diff result SHALL be identical. Evidence: the fixture "desk_diff INTENTIONAL difference: repeated lines pair by stable id" in scripts/parity-check.mjs, where the Node release prints 4 diff lines and the Rust build prints 8. */
    }
    requirement parityLimits {
      doc /* The reference fixture set SHALL hold at least 10 parity fixtures, including the 2-sheet schematic, the 200-sheet schematic, one mechanism fixture, one circuit fixture, one PCB fixture, and one fixture per desk adapter (SysMLEdge, Atelier, Solidleaf, Copperleaf, Datumleaf, Endleaf and Syngraph). On this set, the Rust build SHALL meet the latency and memory limits of INK-R141. */
    }
    :>> method = InkmiragianInterfaces::VerificationMethod::test;
    :>> verifiedBy = ("VER-113", "VER-114", "VER-115");
    :>> group = "release";
  }
}


package SystemiragianLocalLessonsVerification {
  private import InkmiragianInterfaces::*;
  private import InkmiragianRequirements::*;

  verification def <'VER-103'> VerifyLocalValidatedResultsAndLessons {
    subject client : McpToolSet;
    objective {
      verify LocalValidatedResultsAndLessons;
    }
    doc /* With a mock SysMLEdge public face, at the end of a first pass, store a validated result and a lesson as proposals through the SysMLEdge adapter; confirm that the saved graph changes only after a human Save. Save them as a human. End the systemiragian process and start it again. Store a different validated result and lesson for a second pass and save them. At the start of the idea, model, hardware and software, and validation steps of the next pass, retrieve the stored content through the SysMLEdge adapter and confirm that all four entries are returned unchanged, each linked to its pass. Make SysMLEdge unavailable: confirm refusal with sysmledgeFaceUnavailable and no write. Confirm that lesson storage contacts no other desk and no MemNet gateway and exposes no credential. */
  }
  verification def <'VER-104'> VerifyLessonTransferThroughDesks {
    subject client : McpToolSet;
    objective {
      verify LessonTransferThroughDesks;
    }
    doc /* With a mock SysMLEdge desk, a mock product desk and a mock online MemNet and mock MemNet gateway: send a lesson stored under INK-R139 from the mock SysMLEdge desk to the mock desk and confirm one proposal under the user's own desk key and no saved change before a human Save. Read a different lesson from the mock desk and confirm it is staged unchanged as a proposal through the SysMLEdge adapter. Repeat with the desk unavailable, refusing, read-only and redirecting to the mock online MemNet: confirm refusal where the transfer cannot proceed, no write to either graph and no followed redirect. Confirm through all recorded connections that systemiragian never connects to the mock online MemNet or the mock MemNet gateway and that no credential appears in any output. */
  }

  verification def <'VER-107'> VerifyCompactGraphContext {
    subject client : InkmiragianInterfaces::McpToolSet;
    objective {
      verify SchematicDigestTool;
    }
    doc /* Use fixtures with a large source schematic, mechanism, circuit, desk file and history. Call each digest tool and the read-only desk status and diff tools with default inputs: confirm the responses contain digest summaries, differences or graph nodes and relations, and do not contain the whole source files or histories. Make one file on the desk differ from the local file and confirm desk_diff returns that difference. Until the Rust schematic reader passes parity, confirm the Rust schematic_digest refuses with notYetPorted; after parity, confirm the Rust schematic reader returns the same result as the recorded schematic-digest reference. */
  }

  verification def <'VER-110'> VerifyGoodCodeChanges {
    subject client : InkmiragianInterfaces::McpToolSet;
    objective {
      verify ModelFirst;
    }
    doc /* For a code change and its model change, confirm the model change was saved first and the code traces to its requirement ids. Use desk_diff and stamp_verify: confirm matching desk files pass, and a changed local desk file is shown as a difference and fails stamp_verify. Confirm the change's verification checks pass before it is proposed for review. Inspect the change and confirm it is no more complex than the modelled behaviour needs and introduces no duplicate implementation. */
  }

  verification def <'VER-111'> VerifyBoundedOperationPerformance {
    subject client : InkmiragianInterfaces::McpToolSet;
    objective {
      verify BoundedOperationPerformance;
    }
    doc /* On the 200-sheet schematic fixture, measure the Rust build: confirm a cold start completes in under 50 ms, repeat warm calls of each digest tool, a desk call and a local MemNet query and confirm their p95 is under 100 ms excluding network time, and confirm peak memory is under 64 MB on that fixture. Simulate a slow desk, a slow digest and a large local graph that reach each limit: confirm the operation stops, reports a refusal or a clearly marked partial result, and saves nothing to an online desk. */
  }

  verification def <'VER-112'> VerifyModelDefinedAlgorithms {
    subject client : InkmiragianInterfaces::McpToolSet;
    objective {
      verify BoundedOperationPerformance;
    }
    doc /* Inspect the model for the digest, diff and graph-slice algorithms and their complexity bounds, and trace each to its implementing code. Run a digest, a repeated digest of unchanged input, desk_diff and a graph-slice query against instrumented fixtures that contain a large unrelated graph, unrelated files and a long history. Confirm that the repeated digest uses recorded content hashes, that desk_diff and the graph-slice query return the expected result, and that whenever a graph query suffices the operation queries the graph rather than scanning whole files or histories. Time digest, diff and graph-slice queries, and measure their memory, on the fixture ladder, where each step doubles the input. Confirm that the growth ratio of each measured time and of memory stays under 2.5x per doubling of input, consistent with the complexity bounds of INK-R141. Run a graph-slice query deeper than 5 and above the row caps, and confirm it stops at the depth limit and the row caps. */
  }

  verification def <'VER-113'> VerifyRustBehaviourParity {
    subject client : InkmiragianInterfaces::McpToolSet;
    objective {
      verify RustBehaviourParity;
    }
    doc /* Run the behavioural test corpus of the Node release as black-box tests, through the MCP server over stdio and through the CLI, against the Node release and against the Rust binary on each release target: confirm both pass and give the same tool list, schemas, annotations, outputs, exit codes and refusal codes. Exercise the lesson bridge, the own-graph checks, credential redaction, the feedback tool and attempts to save on a desk: confirm the same results and that neither build saves. Compare MCP transcripts and CLI output of both builds on the same inputs, normalising only the version string. Include the reference fixture set of INK-R142: at least 10 parity fixtures, including the 2-sheet schematic, the 200-sheet schematic, one mechanism fixture, one circuit fixture, one PCB fixture, and one fixture per desk adapter (SysMLEdge, Atelier, Solidleaf, Copperleaf, Datumleaf, Endleaf and Syngraph); apply the named exceptions of INK-R142 to the bridge additions. Under the bridge additions exception, run non-dry mechanism_digest and circuit_digest requesting staging while the Solidleaf and Copperleaf public faces are absent and a linked face is available: confirm the Rust build refuses with solidleafFaceUnavailable and copperleafFaceUnavailable respectively and writes nothing to any desk or to MemNet, whereas the Node release stages to the linked face. Under the desk-only MemNet exception, confirm that the Node release talks to MemNet directly and the Rust build reads and writes MemNet only through the owning desks. Under the desk_diff line pairing exception, run desk_diff on the fixture "desk_diff INTENTIONAL difference: repeated lines pair by stable id" in scripts/parity-check.mjs: confirm that the Node release prints 4 diff lines and the Rust build prints 8, that both describe the same content change, and that every other part of the desk_diff result is identical. Fail if any required fixture is missing. */
  }

  verification def <'VER-114'> VerifyIdenticalDigestOutput {
    subject client : InkmiragianInterfaces::McpToolSet;
    objective {
      verify RustBehaviourParity;
    }
    doc /* Run schematic_digest, mechanism_digest and circuit_digest, as dry runs and as writes, and graph_view JSON, on the reference fixtures with the Node release against a mock MemNet and with the Rust binary against mock public faces of the owning desks: compare the output bytes and the graph content written, and confirm they are identical, including digestSchemaVersion. The check fails unless the reference fixture set holds at least 10 parity fixtures, including the 2-sheet schematic, the 200-sheet schematic, one mechanism fixture, one circuit fixture, one PCB fixture, and one fixture per desk adapter (SysMLEdge, Atelier, Solidleaf, Copperleaf, Datumleaf, Endleaf and Syngraph) (INK-R142). Also run each desk adapter on its fixture, with the named exceptions of INK-R142 applied. Record the fixture set used. */
  }
  verification def <'VER-115'> VerifySchematicTransitionRefusal {
    subject client : InkmiragianInterfaces::McpToolSet;
    objective {
      verify InkmiragianRequirements::SchematicDigestDependency;
    }
    doc /* With Node absent from PATH, and again with Node present and instrumented, call schematic_digest over MCP and run systemiragian schematic digest, each as a dry run and as a write, on a Rust build whose schematic reader has not passed parity: confirm every call refuses with notYetPorted and a message naming the Node release, and that no connection to MemNet or to any other service is opened for the digest. Confirm the Node release still performs the schematic digest. After Rust schematic parity, repeat on the reference fixtures and confirm the Rust reader returns the Node result. In every case confirm the Rust binary starts no Node process. */
  }

  verification def <'VER-116'> VerifyReleaseDistributionChecksums {
    subject client : InkmiragianInterfaces::McpToolSet;
    objective {
      verify InkmiragianRequirements::Packaging;
    }
    doc /* Inspect a GitHub Release of sysci-labs/systemiragian: confirm one binary per release target and a sha256 checksum matching each binary. Install the npm package systemiragian with npm and run it with npx, against a mock of that release for each supported platform: confirm the wrapper fetches the binary of the same version for that platform, verifies its sha256 and forwards arguments, standard input, standard output, standard error and exit codes, including through the inkmiragian alias. Repeat with a mismatching checksum, a missing checksum, and a corrupted download: confirm the wrapper refuses, discards the unverified binary and never installs or runs it. Confirm the legacy inkmiragian npm package remains the deprecated 0.5.0 package pinned to systemiragian 0.5.0. */
  }

  verification def <'VER-117'> VerifyRustReleaseVersionGates {
    subject client : InkmiragianInterfaces::McpToolSet;
    objective {
      verify InkmiragianRequirements::Packaging;
    }
    doc /* Inspect the first Rust release: confirm its version is 0.6.0 in the binary, the MCP server and the npm wrapper, and that its binaries are unsigned and published with sha256 checksums. For a proposed 1.0.0 release, inspect the evidence: confirm full parity tests pass on every release target, including schematic_digest, and that Windows binaries are signed and macOS binaries are signed and notarized. Withhold any one of these and confirm the release is not published as 1.0.0. */
  }

}
