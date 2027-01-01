/*
  inkmiragian -- interfaces, draft 2026-12-18 (model first).
  Shared vocabulary, MCP tool signatures, CLI commands, adapter port,
  stamp format and the cross-repo account interface (open dependency).
  Load order: first.
*/
package InkmiragianInterfaces {
  private import ScalarValues::*;

  enum def DeskId { enum sysmledge; enum atelier; enum solidleaf; enum copperleaf; enum datumleaf; enum endleaf; enum syngraph; }  /* the seven product desks; datumleaf: read-only parts dictionary, no export, no stamp (INK-R40) */
  enum def SyncState { enum inSync; enum drifted; enum noFile; enum localEdit; }
  enum def VerificationMethod { enum test; enum inspection; enum analysisMethod; enum demonstration; }
  enum def RefusalCode {
    doc /* Compact machine code returned on refusal (INK-R27). */
    enum notLoggedIn; enum tokenExpired; enum entitlementDenied; enum dirtyTree;
    enum localEditPresent; enum emptyExport; enum insecureUrl; enum noSuchDesk;
    enum notReadOnly; enum usage; enum adapterStub; enum gitFailed; enum stampMismatch;
    enum noKeychain;  /* no usable OS keychain is available and INKMIRAGIAN_KEYCHAIN=keychain forbids the file; install libsecret or use auto or file (INK-R16) */
    enum invalidArguments;  /* tool rejected caller arguments; message passed through from the desk (INK-R42) */
    enum notXml;  /* schematic file is not Eagle XML, or is older than Eagle 6 (INK-R48) */
    enum sessionRequired;  /* schematic_digest write without a target MemNet session (INK-R48) */
    enum schemaMissing;  /* target MemNet session lacks a circuit node label (INK-R48) */
    enum memnetUnavailable;  /* shared MemNet gateway not reachable or refused the write (INK-R49, INK-R83) */
    enum nonLoopbackHost;  /* legacy code of the Node release: a former MemNet host was not loopback (INK-R49); the Rust build checks the shared gateway against the user's host allowlist (INK-R83) */
    enum graphExceedsCap;  /* circuit graph has more rows than the target session's actual row cap; nothing written (INK-R55) */
    enum memnetNotFound;  /* legacy code of the Node release, passed through from the schematic-digest package when its memnet installation was not found (INK-R58) */
    enum memnetNotRunning;  /* legacy code of the Node release for a schematic_digest write when MemNet was not running; the Rust build reports an unreachable shared MemNet gateway as memnetUnavailable (INK-R58, INK-R83) */
    enum notYetPorted;  /* the Rust build refuses schematic_digest until its Rust schematic reader passes parity; use the Node release (INK-R58, INK-R142) */
    enum gatewayUrlUnset;  /* an operation needs MemNet and gatewayUrl is unset or empty in the configuration and the environment (INK-R83) */
    enum gatewayCredentialUnset;  /* an operation needs MemNet and the gateway credential is unset or empty in the configuration and the environment (INK-R83) */
  }

  attribute def StampFile {
    doc /* One "file: <repo path> <sha256>" line of a version 2 stamp (INK-R18). */
    attribute path : String;
    attribute sha256 : String;
  }

  attribute def Stamp {
    doc /*
      File sysml-models/.desk-rev (INK-R18). Lines "key: value".
      Version 2: required projectId, rev, desk (DeskId), stampVersion = 2,
      and one line "file: <repo path> <sha256>" per applied file (StampFile).
      Legacy single-file form: sha256 instead of file lines; still parsed.
      Optional, release pull only (SysMLEdge 0.13.0): one line release: <Name@Letter> (INK-R18, INK-R37).
      Unknown lines are ignored.
    */
    attribute projectId : String;
    attribute rev : String;
    attribute sha256 : String[0..1];
    attribute files : StampFile[0..*];
    attribute desk : DeskId[0..1];
    attribute stampVersion : Integer[0..1];
    attribute release : String[0..1];
  }

  attribute def DeskInfo {
    doc /* Row of desks_list. Has no token field by design (INK-R17). */
    attribute desk : DeskId;
    attribute hostName : String;
    attribute projectId : String;
    attribute signedIn : Boolean;
    attribute entitled : Boolean;
  }

  attribute def StatusResult {
    attribute syncState : SyncState;
    attribute deskRev : String;
    attribute deskSha256 : String;
    attribute fileSha256 : String[0..1];
  }

  attribute def PullResult {
    attribute noop : Boolean;
    attribute branch : String[0..1];
    attribute prUrl : String[0..1];
    attribute commitSha : String[0..1];
    attribute dryRun : Boolean;
  }

  /* ---- MCP tools (stdio main surface). All return compact JSON; refusals carry a RefusalCode. ---- */
  action def DesksList { doc /* read-only */ out desks : DeskInfo[0..*]; }
  action def DeskStatus { doc /* read-only */ in desk : DeskId; in file : String; out result : StatusResult; }
  action def DeskDiff { doc /* read-only */ in desk : DeskId; in file : String; out unifiedDiff : String; }
  action def DeskPull {
    doc /* mutating: writes the changed applied files and the stamp on a new branch only, opens a PR. Give file, files or all=true. */
    in desk : DeskId; in file : String[0..1]; in files : String[0..*]; in 'all' : Boolean = false; in title : String[0..1]; in release : String[0..1]; in dryRun : Boolean = false; out result : PullResult;
  }
  action def StampVerify { doc /* read-only, local only, no network, no token */ in file : String[0..1]; in files : String[0..*]; in stampPath : String[0..1]; out ok : Boolean; out rev : String; }
  action def DeskCall {
    doc /* relay to an online desk, adds the stored token; allowlisted read-only calls only (INK-R11). For datumleaf it sends no credential, relays only the 13 public read tools (INK-R40), and passes through argument errors as invalidArguments (INK-R42). */
    in desk : DeskId; in tool : String; in argsJson : String; out resultJson : String;
  }

  part def McpToolSet {
    doc /*
      Exactly eleven tools (INK-R05 to INK-R11, INK-R48, INK-R78, INK-R86, graph_view INK-R101, report_feedback INK-R128). No tool for login, token, save, commit or
      merge exists (INK-R12, INK-R17). Only mechanism_digest, circuit_digest, schematic_digest in the Rust build, and lesson transfer write to an online desk, by staging proposals as INK-R84, INK-R85, INK-R94, INK-R140 and INK-R145 allow under the user's own desk key.
    */
    perform action desksList : DesksList;
    perform action deskStatus : DeskStatus;
    perform action deskDiff : DeskDiff;
    perform action deskPull : DeskPull;
    perform action stampVerify : StampVerify;
    perform action deskCall : DeskCall;
    perform action schematicDigest : SchematicDigest;
    perform action mechanismDigest : InkmiragianMechanismInterfaces::MechanismDigest;
    perform action circuitDigest : InkmiragianCircuitInterfaces::CircuitDigest;
    attribute mutatingTools : String[1..*] = ("desk_pull", "schematic_digest", "mechanism_digest", "circuit_digest", "report_feedback");  /* schematic_digest, mechanism_digest and circuit_digest mutate only when dryRun is false (INK-R28) */
    attribute toolNames : String[11] = ("desks_list", "desk_status", "desk_diff", "desk_pull", "stamp_verify", "desk_call", "schematic_digest", "mechanism_digest", "circuit_digest", "graph_view", "report_feedback");
  }

  /* ---- CLI (thin over the same core) ---- */
  part def CliSurface {
    doc /*
      systemiragian mcp   (stdio only; no --http option, INK-R03 is later)
      inkmiragian auth login [--host H] | logout | status | switch | refresh | login --with-token (stdin)
      inkmiragian desk list | status | diff | pull [files...|--all] [--dry-run] [--no-pr] [--base B] [--title T] [--release Name@Letter] | call
      inkmiragian stamp verify [files...] [--stamp path]
      systemiragian view [desk] [--view overview|neighbourhood|traversal|outline] [--from NODE] [--depth N]   (read-only working-graph view; INK-R101)
      systemiragian feedback ["<sentence>"]   (one sentence of feedback, at most 280 characters; INK-R128)
      inkmiragian atelier view [--session S] [--port N] [--no-open]   (local loopback-only read-only graph UI, with a score mode; INK-R43, INK-R59)
      inkmiragian schematic digest <file> --doc D [--session S] [--dry-run | --write] [--prune]   (Fusion/Eagle .sch to the MemNet circuit graph through the shared MemNet gateway configured by gatewayUrl and its credential from configuration or environment; INK-R48, INK-R49, INK-R83)
      inkmiragian mechanism digest <file>   (SolidCraft .sc to the MemNet mechanism graph and optional Solidleaf proposal; INK-R78 to INK-R85)
      inkmiragian circuit digest <file>   (PCBCraft project folder, project.json or .pc to the user MemNet circuit graph, renders and Copperleaf proposals; INK-R86 to INK-R96)
      inkmiragian --help | -h | help ; inkmiragian <command> [<subcommand>] --help | -h   (print usage, exit 0; INK-R41)
      Exit codes: 0 ok, 1 drifted or refused, 2 usage (INK-R26).
    */
    attribute commands : String[1..*] = ("mcp", "auth login", "auth logout", "auth status", "auth switch", "auth refresh", "desk list", "desk status", "desk diff", "desk pull", "desk call", "stamp verify", "view", "feedback", "atelier view", "schematic digest", "mechanism digest", "circuit digest", "--help", "-h", "help");
    attribute exitOk : Integer = 0;
    attribute exitDriftedOrRefused : Integer = 1;
    attribute exitUsage : Integer = 2;
  }

  /* ---- Adapter port (INK-R23, INK-R24, INK-R146) ---- */
  port def DeskAdapterPort {
    doc /*
      id, stampPath(), appliedPath(file), status(file) -> {projectId, rev, fileSha256},
      exportFile(file) -> bytes, optional diff(file), readOnlyCalls() -> allowlist for desk_call.
      The generic adapter port also reads the desk's saved state as a graph (readGraph: nodes and typed edges at one revision) and stages proposals (stageProposal), and has no save, commit or merge operation (INK-R12, INK-R146). In the Rust build, mechanism_digest stages proposals through the Solidleaf adapter (INK-R84, INK-R85), circuit_digest and schematic_digest through the Copperleaf adapter (INK-R94, INK-R145), and lesson transfer through the chosen product desk's adapter (INK-R140).
    */
    attribute id : DeskId;
    in item statusRequest : String;
    out item statusReply : StatusResult;
    out item exportBytes : String;
  }

  /* ---- Cross-repo interface to inkmirage-account and the desks: OPEN DEPENDENCY, not built here (INK-R29) ---- */
  port def AccountDeviceAuthPort {
    doc /*
      OAuth 2.0 device authorization (RFC 8628) at account.inkmirage.xyz.
      Needed from inkmirage-account (merged in inkmirage-account #322, not deployed yet): device_authorization endpoint,
      token endpoint (device_code and refresh_token grants), revocation endpoint,
      introspection or entitlement endpoint listing reachable desks and scopes.
      Needed from each desk: accept the account access token as Bearer, validate per request,
      enforce per-desk entitlement scope. Status: OPEN, owner of inkmirage-account to confirm.
    */
    attribute standardName : String = "RFC 8628";
    attribute issuerHost : String = "account.inkmirage.xyz";
    attribute implementedHere : Boolean = false;
    out item deviceAuthorizationRequest : String;
    in item userCodeAndVerificationUri : String;
    out item tokenRequest : String;
    in item accessAndRefreshToken : String;
    out item revokeRequest : String;
    out item introspectRequest : String;
    in item entitlementList : String;
  }

  port def DeskTokenPort {
    doc /* Desk accepts Bearer account token per request (open, desk side). Legacy per-desk key (e.g. SYSMLEDGE_KEY) via auth login --with-token stays accepted. */
    attribute implementedHere : Boolean = false;
    out item bearerCall : String;
    in item deskReply : String;
  }

  /* ---- Visual Atelier desk for humans (INK-R43 to INK-R47) ---- */
  enum def GraphNodeKind {
    doc /* Node kinds in the local Atelier session graph (INK-R44). */
    enum atelierRow;
    enum deskRev;
    enum proposal;
    enum datumleafPart;
  }

  enum def GraphEdgeKind {
    doc /* Edge kinds in the local Atelier session graph (INK-R44). */
    enum atelierLink;
    enum refsDeskRev;
    enum refsProposal;
    enum refsDatumleafPart;
  }

  attribute def GraphNode {
    doc /* One node in the human visual Atelier desk. stale flags a moved desk rev or Datumleaf audit seq (INK-R45). rowKind, title, movement and rawText support 2D layout and kind-chip plus title rendering (INK-R75, INK-R76). */
    attribute nodeId : String;
    attribute kind : GraphNodeKind;
    attribute label : String;
    attribute rowKind : String[0..1];
    attribute title : String[0..1];
    attribute movement : Integer[0..1];
    attribute rawText : String[0..1];
    attribute stale : Boolean = false;
    attribute staleReason : String[0..1];
    attribute currentRef : String[0..1];
  }

  attribute def GraphEdge {
    doc /* Directed edge between two GraphNode ids (INK-R44). */
    attribute sourceId : String;
    attribute targetId : String;
    attribute kind : GraphEdgeKind;
    attribute relation : String[0..1];
  }

  enum def AtelierRefusalCode {
    doc /* Atelier refusal codes mapped by the Atelier adapter and local view (INK-R68). */
    enum denied;
    enum access_ended;
    enum ticket_expired;
    enum rate_limited;
    enum unavailable;
    enum handle_invalid;
    enum too_large;
  }

  attribute def AtelierRefusal {
    doc /* Mapped Atelier refusal surfaced to the local view without credentials (INK-R68). */
    attribute code : AtelierRefusalCode;
    attribute reason : String[0..1];
    attribute nextAction : String[0..1];
    attribute stopPolling : Boolean = false;
    attribute backoffSeconds : Integer[0..1];
  }

  attribute def AtelierGraphSnapshot {
    doc /* Read-only graph snapshot served to the local browser by inkmiragian atelier view (INK-R43, INK-R44, INK-R66, INK-R67, INK-R68). Holds no credentials. */
    attribute sessionName : String;
    attribute nodes : GraphNode[0..*];
    attribute edges : GraphEdge[0..*];
    attribute latestSeq : Integer[0..1];
    attribute lastRev : String[0..1];
    attribute partial : Boolean = false;
    attribute partialReason : String[0..1];
    attribute refusal : AtelierRefusal[0..1];
  }

  attribute def AtelierViewOptions {
    doc /* CLI options for inkmiragian atelier view (INK-R43, INK-R46). Always binds 127.0.0.1 only. Never carries the Atelier key or UserTicket (loaded from KeyStore or stdin only). */
    attribute sessionName : String;
    attribute bindHost : String = "127.0.0.1";
    attribute bindPort : Integer = 0;
    attribute openBrowser : Boolean = true;
  }

  port def AtelierReadPort {
    doc /* Read-only MCP port to Atelier (atelier.inkmirage.xyz). Uses only changes and read with the user's Atelier key and read-only UserTicket (INK-R46). No write tools, no per-row traverse. */
    attribute readOnlyTools : String[2] = ("changes", "read");
    out item readRequest : String;
    in item readReply : String;
  }

  enum def SchematicNodeKind {
    doc /* Node labels of the MemNet circuit graph written by schematic_digest (INK-R50). Eight kinds; Endleaf uses these names unchanged. */
    enum SchDoc;
    enum SchSheet;
    enum SchPart;
    enum SchGate;
    enum SchPin;
    enum SchNet;
    enum SchSeg;
    enum SchLabel;
  }

  enum def SchematicEdgeKind {
    doc /* Edge types of the MemNet circuit graph written by schematic_digest (INK-R50). */
    enum hasSheet;     /* SchDoc -> SchSheet */
    enum sheetOf;      /* SchGate -> SchSheet */
    enum gateOf;       /* SchGate -> SchPart */
    enum pinOf;        /* SchPin -> SchPart */
    enum pinGate;      /* SchPin -> SchGate */
    enum pinOnNet;     /* SchPin -> SchNet */
    enum segOf;        /* SchSeg -> SchNet */
    enum segOnSheet;   /* SchSeg -> SchSheet */
    enum segPin;       /* SchSeg -> SchPin */
    enum labelOf;      /* SchLabel -> SchSeg */
    enum labelOnSheet; /* SchLabel -> SchSheet */
  }

  attribute def SchematicDigestInput {
    doc /* Input of schematic_digest and of inkmiragian schematic digest (INK-R48). No credential field. gatewayUrl is resolved by systemiragian from the user's configuration or environment and is not an MCP tool argument. */
    attribute file : String;            /* local path of an Autodesk Fusion / Eagle .sch XML file */
    attribute docKey : String;          /* document key: the key prefix of every node of this schematic */
    attribute session : String[0..1];   /* optional explicit MemNet session id, overrides the stored session of this doc; when missing, the Rust schematic reader reuses the doc's stored session or opens one with raised rows (INK-R58) */
    attribute dryRun : Boolean = true;  /* true: parse and report only, no connection to MemNet */
    attribute prune : Boolean = false;  /* true: delete stale imported items of this doc (INK-R51) */
    attribute gatewayUrl : String[0..1];  /* shared MemNet gateway URL resolved from the user's configuration or SYSTEMIRAGIAN_GATEWAY_URL, with the gateway credential from the same sources; no default; missing settings refuse with gatewayUrlUnset or gatewayCredentialUnset (INK-R83, INK-R142) */
  }

  attribute def SchematicDigestResult {
    doc /* Result of schematic_digest (INK-R48). Counts per node and edge kind, warnings with counts for skipped content, source sha256, and write counts. Holds no session id. */
    attribute dryRun : Boolean;
    attribute sourceSha256 : String;
    attribute noop : Boolean;
    attribute nodeCounts : String[0..*];
    attribute edgeCounts : String[0..*];
    attribute warnings : String[0..*];
    attribute created : Integer;
    attribute updated : Integer;
    attribute unchanged : Integer;
    attribute stale : Integer;
    attribute pruned : Integer;
    attribute rowCap : Integer[0..1];  /* actual row cap of the target session, read before writing by the schematic reader through the shared MemNet gateway; absent on dryRun (INK-R58) */
  }

  action def SchematicDigest {
    doc /* Reads the schematic with the Rust reader ported from the schematic-digest package and returns the equivalent result; refuses with notYetPorted until that reader passes parity. Mutating only when dryRun is false (INK-R48, INK-R58). */
    in input : SchematicDigestInput;
    out result : SchematicDigestResult;
  }

  attribute def SchematicDigestDependency {
    doc /* The schematic-digest package is the reference for the Rust schematic reader: it defines the circuit graph schema, readers, writer and session state file (INK-R58). The Rust build ports the reader and does not depend on or spawn Node. */
    attribute packageName : String = "schematic-digest";
  }

  /* ---- Atelier score mode (INK-R59 to INK-R65) ---- */
  enum def ScoreNoteState {
    doc /* State carried by a task note in score mode (INK-R60). playing is inferred from the current movement of the latest progress row and is labelled as inferred. */
    enum waiting;
    enum playing;
    enum done;
    enum blocker;
    enum escalate;
  }

  enum def ScoreReviewScope {
    doc /* Scope of a concertmaster review row (INK-R59). */
    enum scoreCheck;
    enum boundary;
    enum finalCombined;
  }

  enum def ScoreCloseState {
    doc /* Close state of a symphony in score mode (INK-R72). closed only when the close row records closed or merged without pending; awaitingMerge when a close row is pending or ready to merge; open when no close row exists. */
    enum open;
    enum awaitingMerge;
    enum closed;
  }

  attribute def ScoreNote {
    doc /* One task row placed on a staff in a measure (INK-R60). summary holds the concise human one-line text and rawText holds the full row for on-demand inspection (INK-R70). */
    attribute rowId : String;
    attribute partId : String;
    attribute movement : Integer;
    attribute noteState : ScoreNoteState;
    attribute stateInferred : Boolean = false;
    attribute held : Boolean = false;
    attribute summary : String[0..1];
    attribute rawText : String[0..1];
    attribute testGateRowIds : String[0..*];
  }

  attribute def ScoreDependsLink {
    doc /* A depends-on edge drawn as a link between two notes (INK-R60). */
    attribute fromRowId : String;
    attribute toRowId : String;
  }

  attribute def ScoreBoundary {
    doc /* A named boundary from a plan row, with its review result (INK-R60). */
    attribute boundaryId : String;
    attribute afterMovement : Integer;
    attribute reviewResult : String[0..1];
    attribute heldPartIds : String[0..*];
  }

  attribute def ScoreSymphony {
    doc /* One symphony rebuilt from its rows (INK-R59). movementCount comes only from plan rows. */
    attribute askRowId : String;
    attribute label : String;
    attribute movementCount : Integer[0..1];
    attribute notes : ScoreNote[0..*];
    attribute dependsLinks : ScoreDependsLink[0..*];
    attribute boundaries : ScoreBoundary[0..*];
    attribute nowMovement : Integer[0..1];
    attribute progressCounts : String[0..1];
    attribute recomputedCounts : String[0..1];
    attribute progressMismatch : Boolean = false;
    attribute marks : ScoreMark[0..*];
    attribute closeState : ScoreCloseState = ScoreCloseState::open;
    attribute closed : Boolean = false;
  }

  attribute def ScoreMark {
    doc /* A move, steer, replan, handoff or stop row shown as a mark on the score (INK-R59). kind is move, steer, replan, handoff or stop. summary holds concise one-line text and rawText holds the full row for on-demand inspection (INK-R70). */
    attribute rowId : String;
    attribute kind : String;
    attribute movement : Integer[0..1];
    attribute partIds : String[0..*];
    attribute summary : String[0..1];
    attribute rawText : String[0..1];
  }

  attribute def ScoreSoloLine {
    doc /* One solo job shown as one compact line (INK-R60). */
    attribute rowIds : String[1..*];
    attribute label : String;
    attribute noteState : ScoreNoteState;
  }

  attribute def UnplacedRow {
    doc /* A row shown as unplaced because its placement data is missing or malformed, or its kind is not read (INK-R64). */
    attribute rowId : String;
    attribute reason : String;
  }

  attribute def NeedsYouItem {
    doc /* One owner-gated item on the Needs you line (INK-R61). kind is pendingClose, ownerBlocker or saveWaiting. label holds the concise human one-line summary and rawText holds the full row for on-demand inspection (INK-R70). */
    attribute rowId : String;
    attribute kind : String;
    attribute label : String;
    attribute rawText : String[0..1];
  }

  attribute def AtelierScoreSnapshot {
    doc /* Read-only score snapshot served to the local browser by score mode (INK-R59, INK-R67, INK-R68). Holds no credentials. */
    attribute sessionName : String;
    attribute symphonies : ScoreSymphony[0..*];
    attribute soloLines : ScoreSoloLine[0..*];
    attribute unplaced : UnplacedRow[0..*];
    attribute needsYou : NeedsYouItem[0..*];
    attribute latestSeq : Integer[0..1];
    attribute lastRev : String[0..1];
    attribute partial : Boolean = false;
    attribute partialReason : String[0..1];
    attribute refusal : AtelierRefusal[0..1];
  }

}
