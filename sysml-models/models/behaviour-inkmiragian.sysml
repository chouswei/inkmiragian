/*
  inkmiragian -- behaviour, draft 2026-12-18. Four flows as ordered actions.
  Each action names the requirement it serves in its doc.
*/
package InkmiragianBehaviour {
  private import ScalarValues::*;
  private import InkmiragianInterfaces::*;

  action def AuthLoginFlow {
    doc /* INK-R14, R15, R16, R29. inkmirage-account device endpoints merged (#322), not deployed yet. One login, one shared token for all desks. */
    action requestDeviceCode;      /* CLI -> account: device_authorization */
    action showUserCodeAndUrl;     /* CLI prints code and URL; the token never printed */
    action humanApprovesInBrowser; /* human gate: account.inkmirage.xyz */
    action pollTokenEndpoint;      /* slow_down and expired_token handled per RFC 8628 */
    action storeToken;             /* one token per account in the OS keychain; else a 0600 file with one stderr notice; INKMIRAGIAN_KEYCHAIN=keychain refuses noKeychain, =file uses the file with no notice */
    action listEntitledDesks;      /* introspection / entitlement */
    first requestDeviceCode then showUserCodeAndUrl;
    first showUserCodeAndUrl then humanApprovesInBrowser;
    first humanApprovesInBrowser then pollTokenEndpoint;
    first pollTokenEndpoint then storeToken;
    first storeToken then listEntitledDesks;
  }

  action def DeskPullFlow {
    doc /* INK-R08, R09, R13, R20, R21, R31, R33, R37. --all leaves out proposals/. A release pull names the release in the stamp, commit and PR; a sharing ticket file from the export is written to disk after the commit, never staged. Local git and gh only. */
    action checkTree;            /* refuse dirtyTree */
    action checkLocalFile;       /* refuse localEdit when any named file's sha differs from the stamp */
    action readDeskStatus;       /* adapter.status: projectId, rev, sha */
    action decideNoop;           /* in sync -> end, noop true */
    action exportFromDesk;       /* adapter export of the desk; refuse emptyExport */
    action planIfDryRun;         /* dryRun stops here, writes nothing */
    action createBranch;         /* desk-pull/<rev> */
    action writeFileAndStamp;    /* the changed applied files and the stamp */
    action commitAndPush;        /* customer's git */
    action openPullRequest;      /* customer's gh; never merge */
    first checkTree then checkLocalFile;
    first checkLocalFile then readDeskStatus;
    first readDeskStatus then decideNoop;
    first decideNoop then exportFromDesk;
    first exportFromDesk then planIfDryRun;
    first planIfDryRun then createBranch;
    first createBranch then writeFileAndStamp;
    first writeFileAndStamp then commitAndPush;
    first commitAndPush then openPullRequest;
  }

  action def DeskCallRelayFlow {
    doc /* INK-R11, R12, R17, R21, R22, R38, R40, R42. The agent supplies tool and args; the server supplies the credential. For datumleaf, attachCredential is skipped, the allowlist is the 13 public read tools, and argument errors pass through as invalidArguments. */
    action resolveDesk;          /* refuse noSuchDesk, adapterStub */
    action checkAllowlist;       /* refuse notReadOnly */
    action attachCredential;     /* internal, never in the reply */
    action callOnlineDesk;       /* https only */
    action redactAndReturn;      /* strip any credential-shaped field; pass through plain-text argument errors as invalidArguments (INK-R42) */
    first resolveDesk then checkAllowlist;
    first checkAllowlist then attachCredential;
    first attachCredential then callOnlineDesk;
    first callOnlineDesk then redactAndReturn;
  }

  action def StampVerifyCiFlow {
    doc /* INK-R10, R18, R19. No token, no network. */
    action checkoutRepo;
    action runStampVerify;       /* npx inkmiragian stamp verify [files...]; optional release check of the stamp's release line */
    action compareSha256;        /* mismatch -> DRIFT, exit 1 */
    first checkoutRepo then runStampVerify;
    first runStampVerify then compareSha256;
  }

  action def AtelierViewFlow {
    doc /* INK-R43 to R47, INK-R66 to R69, INK-R74 to R77. Local loopback-only read-only visual graph of an Atelier session for humans. */
    action loadAtelierCredentials; /* read user's Atelier key from KeyStore and read-only UserTicket from KeyStore or stdin; never argv/URL/logs (INK-R46) */
    action fetchSessionChanges;    /* page Atelier changes (limit 100, follow more/next; since lastRev on refresh), filter op "tombstoned", re-list once on handle_invalid (INK-R66, R67, R68, R69) */
    action readChangedRows;        /* Atelier read only for changed handles (<=10 per call), collecting row text and links without per-row traverse (INK-R67, R69) */
    action handleRefusal;          /* map Atelier refusal codes; stop polling on denied/access_ended/ticket_expired, back off on rate_limited/unavailable, surface code and nextAction (INK-R68) */
    action extractCrossDeskRefs;   /* parse projectId@rev, proposal ids, and Datumleaf partId@atSeq from row text */
    action checkStaleness;         /* read-only desk_status and Datumleaf resolve_part/get_history; flag moved revs or seqs */
    action buildGraphSnapshot;     /* build AtelierGraphSnapshot (nodes, edges from read links, stale flags, partial flag if capped); scrub key, ticket and atb_/ato_/atc_/atk_ (INK-R46, R66, R69) */
    action serveLoopbackPage;      /* bind 127.0.0.1 only, GET-only read-only web UI; 2D layout by movement/kind with depends-on highlight, kind-chip plus title labels, segmented nav, responsive 390px/1440px fit with zero overflow, pause periodic polling when tab hidden, open browser unless --no-open (INK-R43, R67, R74 to R77) */
    first loadAtelierCredentials then fetchSessionChanges;
    first fetchSessionChanges then readChangedRows;
    first readChangedRows then handleRefusal;
    first handleRefusal then extractCrossDeskRefs;
    first extractCrossDeskRefs then checkStaleness;
    first checkStaleness then buildGraphSnapshot;
    first buildGraphSnapshot then serveLoopbackPage;
  }

  action def SchematicDigestFlow {
    doc /* INK-R48, INK-R58, INK-R83. Read the schematic with the Rust schematic reader, calling no Node package; until that reader passes parity, refuse with notYetPorted. Every MemNet read or write goes only through the Copperleaf desk adapter. */
    action readSchematic;   /* Rust schematic reader, same input; refuses with notYetPorted until parity; a write uses only the Copperleaf desk adapter */
    action returnResult;    /* Rust reader result or refusal, matching the reference output; no session id */
    first readSchematic then returnResult;
  }

  action def AtelierScoreFlow {
    doc /* INK-R59 to INK-R74. Score mode of inkmiragian atelier view: one session's symphonies rebuilt from rows and drawn as a score. Same key, UserTicket, incremental changes+read and loopback server as AtelierViewFlow. */
    action loadAtelierCredentials; /* key from KeyStore and read-only UserTicket from KeyStore or stdin (INK-R46) */
    action fetchSessionRows;       /* incremental Atelier changes (limit 100, since lastRev, filter op "tombstoned", re-list once on handle_invalid) and read only for changed handles (<=10 per call); no search or traverse (INK-R46, R67, R68, R69) */
    action groupSymphonies;        /* rows bound to each ask row by part-of links; solo jobs kept apart (INK-R59) */
    action rebuildScore;           /* movements from plan rows, parts from task rows, depends-on edges, states from the latest done, blocker or escalate row per part, playing inferred for a part in the current movement of the latest progress row with no done or blocker row yet and labelled inferred from current movement, later movements waiting, earlier movements with no such row waiting, none playing when there is no progress row, move marks, steer, replan, handoff and stop marks, reviews, digests, progress, close; cross-check progress counts (INK-R59, INK-R60) */
    action markUnplaced;           /* missing or malformed placement data, or a kind score mode does not read -> unplaced with reason; never invent a movement (INK-R64) */
    action collectNeedsYou;        /* owner-gated items: pending close or merge, blocker reported to the owner, model Save waiting (INK-R61) */
    action serveScorePage;         /* 127.0.0.1 only, GET-only; concise one-line summaries with raw text on demand, Movement i of n header, awaiting merge vs closed state, zero horizontal overflow at 390px and 1440px, collision-free phone badges/marks and depends-on cues, segmented nav and AA contrast; periodic GET polling paused when tab hidden; refusal handling per INK-R68 (INK-R62, INK-R63, INK-R65, R67, R68, R70 to R74) */
    first loadAtelierCredentials then fetchSessionRows;
    first fetchSessionRows then groupSymphonies;
    first groupSymphonies then rebuildScore;
    first rebuildScore then markUnplaced;
    first markUnplaced then collectNeedsYou;
    first collectNeedsYou then serveScorePage;
  }

}
