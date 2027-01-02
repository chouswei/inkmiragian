/*
  inkmiragian -- system of interest and house root package (imports last in load order).
  Draft 2026-12-18, model first. Owner: chouswei.
*/
package InkmiragianSystem {
  private import ScalarValues::*;
  private import InkmiragianInterfaces::*;
  private import InkmiragianRequirements::*;
  private import InkmiragianBehaviour::*;
  private import InkmiragianDeploy::*;
  private import InkmiragianVerification::*;
  private import InkmiragianMechanismSystem::*;
  private import InkmiragianCircuitSystem::*;

  part def Component { doc /* One buildable part. satisfies lists the INK-R ids it must meet. */ attribute satisfies : String[1..*]; }

  part def Core :> Component { doc /* Sync logic behind injected DeskAdapter, ClientFs and Runner. */ }
  part def McpServer :> Component { doc /* stdio only in v1; loopback HTTP later (INK-R03). */ perform action tools : McpToolSet; }
  part def Cli :> Component { doc /* Thin layer over Core. */ }
  part def AdapterInterface :> Component { port adapterPort : DeskAdapterPort; }
  part def SysmledgeAdapter :> Component { doc /* Real (INK-R23). */ attribute stub : Boolean = false; }
  part def EndleafAdapter :> Component { doc /* Endleaf desk adapter (INK-R24, INK-R157). In the Rust build it is no longer a stub: it serves the operations the Endleaf public face provides and refuses the others with endleafExportUnavailable. The Node release keeps the stub. */ attribute stub : Boolean = true; }
  part def CopperleafAdapter :> Component { doc /* Copperleaf desk adapter (INK-R24, INK-R155). In the Rust build it is no longer a stub: it serves the operations the Copperleaf public face provides, including the circuit proposal staging of the Copperleaf circuit adapter, and refuses the others with copperleafFaceUnavailable. The Node release keeps the stub. */ attribute stub : Boolean = true; }
  part def DatumleafAdapter :> Component {
    doc /* Real, read-only (INK-R39, R40, R42). Relays the 13 public read tools (including graph reads neighbors, traverse, path and guide) of https://datumleaf.inkmirage.xyz/mcp through desk_call; passes argument errors through as invalidArguments; refuses prepare_write, submit_write and unknown tools notReadOnly; sends no credential. status, diff and pull refuse: Datumleaf has no export and no stamp. */
    attribute stub : Boolean = false;
    attribute readOnlyTools : String[13] = ("resolve_part", "get_specs", "compare_parts", "search_by_spec", "cite", "list_parameters", "get_source", "explain_discrepancy", "get_history", "neighbors", "traverse", "path", "guide");
  }
  part def KeyStore :> Component { doc /* Token store: OS keychain; with none usable, a 0600 file with one stderr notice; INKMIRAGIAN_KEYCHAIN=keychain refuses noKeychain, =file uses the file with no notice. Never read by a tool (INK-R16, R17). Name kept from the brief; holds account tokens. */ }
  part def GitBridge :> Component { doc /* Wraps customer's git and gh. */ }
  part def StampModule :> Component { doc /* Read, write, verify .desk-rev. */ }
  part def AuthClient :> Component { doc /* Device flow client for inkmirage-account (open dependency). */ port account : AccountDeviceAuthPort; port desk : DeskTokenPort; }
  part def GuiPlaceholder :> Component { doc /* Later, read only (general desk GUI; Atelier graph view is AtelierViewServer). */ }
  part def AtelierAdapter :> Component {
    doc /* Read-only Atelier MCP client for atelier view and score mode (INK-R46, INK-R68). Calls only changes and read using the user's Atelier key and read-only UserTicket; maps Atelier refusal codes and scrubs credentials. */
    port atelierPort : AtelierReadPort;
    attribute readOnlyTools : String[2] = ("changes", "read");
  }
  part def AtelierViewServer :> Component {
    doc /* Local loopback-only (127.0.0.1), read-only HTTP server and graph/score builder for inkmiragian atelier view (INK-R43 to INK-R47, INK-R59 to INK-R77). No writes, no remote listener, no credentials sent to browser; pages changes, refreshes incrementally, filters tombstones, builds edges from read links, handles Atelier refusals, and serves polished responsive score and 2D graph views. */
    attribute bindHost : String = "127.0.0.1";
    attribute readOnly : Boolean = true;
  }

  part def SchematicDigester :> Component {
    doc /* Reads schematics with the Rust schematic reader and returns the same result as the schematic-digest reference; until that reader passes parity, refuses with notYetPorted. Calls no Node package and reaches the user's MemNet only through the Copperleaf desk adapter (INK-R48, INK-R58, INK-R83). */
  }

  part inkmiragian {
    doc /* systemiragian is the bridge between the human, the AI agents, the online desks, and the applications in the user's PC. */
    part productBridge : SystemiragianDeskAdapters::ProductBridge { :>> satisfies = ("INK-R143","INK-R144","INK-R145","INK-R146","INK-R147","INK-R148","INK-R149","INK-R150","INK-R151","INK-R152","INK-R153","INK-R154","INK-R155","INK-R156","INK-R157","INK-R158","INK-R159","INK-R160","INK-R161","INK-R162","INK-R163","INK-R164","INK-R165","INK-R166"); }

    /* The four ends of the bridge (INK-R01, INK-R164). */
    part humanEnd : SystemiragianDeskAdapters::HumanEnd { :>> satisfies = ("INK-R01","INK-R164"); }
    part agentEnd : SystemiragianDeskAdapters::AgentEnd { :>> satisfies = ("INK-R01","INK-R164"); }
    part onlineDesksEnd : SystemiragianDeskAdapters::OnlineDesksEnd { :>> satisfies = ("INK-R01","INK-R144","INK-R146","INK-R164"); }
    part pcApplicationsEnd : SystemiragianDeskAdapters::PcApplicationsEnd { :>> satisfies = ("INK-R01","INK-R159","INK-R160","INK-R164","INK-R165"); }

    /* The paths between the ends, including the remote-control paths (INK-R164, INK-R165). */
    connection appToDesk : SystemiragianDeskAdapters::BridgePath connect pcApplicationsEnd.toDesk to onlineDesksEnd.fromApp;
    connection deskToApp : SystemiragianDeskAdapters::BridgePath connect onlineDesksEnd.toApp to pcApplicationsEnd.fromDesk;
    connection agentToDesk : SystemiragianDeskAdapters::BridgePath connect agentEnd.toDesk to onlineDesksEnd.fromAgent;
    connection agentToApp : SystemiragianDeskAdapters::BridgePath connect agentEnd.toApp to pcApplicationsEnd.fromAgent;
    connection humanToApp : SystemiragianDeskAdapters::BridgePath connect humanEnd.toApp to pcApplicationsEnd.fromHuman;
    connection deskToHuman : SystemiragianDeskAdapters::BridgePath connect onlineDesksEnd.toHuman to humanEnd.fromDesk;
    connection humanToSave : SystemiragianDeskAdapters::BridgePath connect humanEnd.toSave to onlineDesksEnd.fromHuman;
    connection appToDatumleafParts : SystemiragianDeskAdapters::BridgePath connect pcApplicationsEnd.toParts to onlineDesksEnd.parts;

    /* One adapter per desk, under the root part (INK-R146). */
    part sysmledgeDeskAdapter : SystemiragianDeskAdapters::SysmledgeProductAdapter { :>> satisfies = ("INK-R146","INK-R152"); }
    part atelierDeskAdapter : SystemiragianDeskAdapters::AtelierProductAdapter { :>> satisfies = ("INK-R146","INK-R153"); }
    part solidleafDeskAdapter : SystemiragianDeskAdapters::SolidleafProductAdapter { :>> satisfies = ("INK-R146","INK-R154"); }
    part copperleafDeskAdapter : SystemiragianDeskAdapters::CopperleafProductAdapter { :>> satisfies = ("INK-R146","INK-R155"); }
    part datumleafDeskAdapter : SystemiragianDeskAdapters::DatumleafProductAdapter { :>> satisfies = ("INK-R146","INK-R156"); }
    part endleafDeskAdapter : SystemiragianDeskAdapters::EndleafProductAdapter { :>> satisfies = ("INK-R146","INK-R157"); }
    part syngraphDeskAdapter : SystemiragianDeskAdapters::SyngraphProductAdapter { :>> satisfies = ("INK-R146","INK-R158"); }
    part solidleafProposalPath : InkmiragianMechanismSystem::SolidleafAdapter { :>> satisfies = ("INK-R84","INK-R85","INK-R154"); }
    part copperleafCircuitProposalPath : InkmiragianCircuitSystem::CopperleafCircuitAdapter { :>> satisfies = ("INK-R94","INK-R95","INK-R155"); }

    /* The one generic remote-app port, specialised by the SolidCraft and PCBCraft applications (INK-R165). */
    port remoteApp : SystemiragianDeskAdapters::RemoteAppPort;

    part core : Core { :>> satisfies = ("INK-R01","INK-R33"); }
    part mcpServer : McpServer { :>> satisfies = ("INK-R02","INK-R05","INK-R06","INK-R07","INK-R08","INK-R11","INK-R12","INK-R17","INK-R28","INK-R38","INK-R48"); }
    part cli : Cli { :>> satisfies = ("INK-R04","INK-R15","INK-R26","INK-R41","INK-R43"); }
    part adapterInterface : AdapterInterface { :>> satisfies = ("INK-R23","INK-R24"); }
    part sysmledge : SysmledgeAdapter { :>> satisfies = ("INK-R23"); }
    part endleaf : EndleafAdapter { :>> satisfies = ("INK-R24"); }
    part copperleaf : CopperleafAdapter { :>> satisfies = ("INK-R24"); }
    part datumleaf : DatumleafAdapter { :>> satisfies = ("INK-R39", "INK-R40", "INK-R42"); }
    part atelier : AtelierAdapter { :>> satisfies = ("INK-R46", "INK-R68"); }
    part atelierView : AtelierViewServer { :>> satisfies = ("INK-R43", "INK-R44", "INK-R45", "INK-R46", "INK-R47", "INK-R59", "INK-R60", "INK-R61", "INK-R62", "INK-R63", "INK-R64", "INK-R65", "INK-R66", "INK-R67", "INK-R68", "INK-R69", "INK-R70", "INK-R71", "INK-R72", "INK-R73", "INK-R74", "INK-R75", "INK-R76", "INK-R77"); }
    part keyStore : KeyStore { :>> satisfies = ("INK-R16","INK-R17","INK-R30"); }
    part gitBridge : GitBridge { :>> satisfies = ("INK-R08","INK-R09","INK-R13","INK-R20","INK-R21","INK-R37"); }
    part stamp : StampModule { :>> satisfies = ("INK-R10","INK-R18","INK-R19","INK-R37"); }
    part authClient : AuthClient { :>> satisfies = ("INK-R14","INK-R15","INK-R22","INK-R29"); }
    part gui : GuiPlaceholder { :>> satisfies = ("INK-R25"); }
    part schematicDigester : SchematicDigester { :>> satisfies = ("INK-R48","INK-R49","INK-R50","INK-R51","INK-R52","INK-R53","INK-R54","INK-R55","INK-R56","INK-R57","INK-R58"); }
  }

  part externalActors {
    part agent;     /* Claude Code, Cursor: drives the MCP server, never sees credentials */
    part human;     /* customer: approves login in browser, merges PR */
    part ci;        /* verifies stamp, no token */
  }
  requirement <'INK-R143'> SystemiragianLocalBridge : InkReq {
    subject bridge : SystemiragianDeskAdapters::ProductBridge;
    attribute requirementId : String = "INK-R143";
    doc /* systemiragian is the bridge between the human, the AI agents, the online desks, and the applications in the user's PC. It SHALL be the single local bridge on the user's PC, reaching the user's own MemNet graph only through the owning desk's adapter, and its exchanges with a desk SHALL carry graphs, with SysML and other formats produced only at the boundary (INK-R01). */
    doc /* Reason: Extends INK-R01; the desk-only MemNet rules are INK-R83 and INK-R148. */
    :>> method = InkmiragianInterfaces::VerificationMethod::test; :>> verifiedBy = ("VER-119"); :>> group = "shape";
  }

  requirement <'INK-R144'> EveryDeskReachable : InkReq {
    subject bridge : SystemiragianDeskAdapters::ProductBridge;
    attribute requirementId : String = "INK-R144";
    doc /* Every product desk in the systemiragian desk registry SHALL be reachable through the bridge by exactly one desk adapter. */
    doc /* Reason: The registry initially holds SysMLEdge, Atelier, Solidleaf, Copperleaf, Datumleaf, Endleaf and Syngraph. */
    requirement discoverable { doc /* In the Rust build, desks_list SHALL list every registered product desk, keeping the existing fields (INK-R05) and showing whether each adapter is available or unavailable, with the refusal code when unavailable. */ }
    requirement missingAdapter { doc /* A request naming a registered desk without an adapter SHALL refuse with deskAdapterMissing and write nothing. */ }
    :>> method = InkmiragianInterfaces::VerificationMethod::test; :>> verifiedBy = ("VER-120"); :>> group = "shape";
  }

  requirement <'INK-R145'> BidirectionalBridge : InkReq {
    subject bridge : SystemiragianDeskAdapters::ProductBridge;
    attribute requirementId : String = "INK-R145";
    doc /* In the Rust build, systemiragian SHALL send each non-dry digest write to its owning desk, which writes it straight into its working graph without a proposal or a Save (INK-R148); when the user also requests a change to the desk record from a local digest, systemiragian SHALL stage that change only through that desk's adapter as a proposal that only a human can save, and SHALL bring desk state back through desk_status, desk_diff and desk_pull (INK-R06 to INK-R09). */
    doc /* Reason: Adds the schematic digest proposal to the allowed proposal writes of INK-R12 for the Rust build. Staging a desk-record proposal from a digest remains opt-in, and dry runs remain local. */
    requirement schematicMapping { doc /* schematic_digest (INK-R48) SHALL map to Copperleaf, preserving the separate schematic reader. */ }
    requirement circuitMapping { doc /* circuit_digest (INK-R86) SHALL map to Copperleaf as INK-R92 to INK-R94 require. */ }
    requirement mechanismMapping { doc /* mechanism_digest (INK-R78) SHALL map to Solidleaf as INK-R84, INK-R98 and INK-R100 require. */ }
    requirement unavailableDigestStaging { doc /* Digest staging goes only through the desk's adapter. While the Solidleaf adapter refuses with solidleafFaceUnavailable, mechanism_digest proposal staging SHALL refuse with solidleafFaceUnavailable; while the Copperleaf adapter refuses with copperleafFaceUnavailable, circuit_digest proposal staging SHALL refuse with copperleafFaceUnavailable. In both cases nothing SHALL be written to the desk or to MemNet, and the Rust build SHALL NOT stage the proposal through any other path or use another desk as a fallback. */ }
    requirement documentsGap { doc /* documentsDigestMissing is a named gap: systemiragian has no documents digest tool. Endleaf, the document desk, is its suggested target; that target is not confirmed. No documents tool SHALL be exposed until this gap is modelled and implemented. */ }
    requirement localDesignTools { doc /* SolidCraft and PCBCraft SHALL be the PC applications of the bridge, remote-controlled through the one generic remote-app port SystemiragianDeskAdapters::RemoteAppPort (INK-R165). */ }
    :>> method = InkmiragianInterfaces::VerificationMethod::test; :>> verifiedBy = ("VER-119"); :>> group = "shape";
  }

}

package SystemiragianDeskAdapters {
  private import ScalarValues::*;
  private import InkmiragianInterfaces::*;
  private import InkmiragianRequirements::*;
  private import InkmiragianSystem::Component;

  enum def ProductBridgeRefusalCode {
    doc /* Additional refusal codes of the Rust build, returned as RefusalCode values under INK-R27. */
    enum deskAdapterMissing;
    enum atelierExportUnavailable;
    enum sysmledgeFaceUnavailable;
    enum solidleafFaceUnavailable;
    enum copperleafFaceUnavailable;
    enum datumleafExportUnavailable;
    enum endleafExportUnavailable;
    enum syngraphFaceUnavailable;
  }

  abstract part def ProductDeskAdapter :> Component {
    doc /* The one adapter contract of the Rust build for desk_status, desk_pull, desk_diff and desk_call, plus graph reads of the saved desk state (readGraph), proposal staging for desk-record changes and lessons (stageProposal), and, for Solidleaf and Copperleaf, digest writes into the desk working graph (INK-R148); no save, commit or merge. */
    port readPort : DeskAdapterPort;
    attribute product : String;
  }

  part def SysmledgeProductAdapter :> ProductDeskAdapter { doc /* SysMLEdge adapter. MemNet reads and writes refuse with sysmledgeFaceUnavailable while the SysMLEdge face is unavailable. */ :>> product = "SysMLEdge"; }
  part def AtelierProductAdapter :> ProductDeskAdapter { doc /* Atelier adapter. Unavailable operations refuse with atelierExportUnavailable. */ :>> product = "Atelier"; }
  part def SolidleafProductAdapter :> ProductDeskAdapter { doc /* Solidleaf adapter. Unavailable operations refuse with solidleafFaceUnavailable. */ :>> product = "Solidleaf"; }
  part def CopperleafProductAdapter :> ProductDeskAdapter { doc /* Copperleaf adapter. Unavailable operations refuse with copperleafFaceUnavailable. */ :>> product = "Copperleaf"; }
  part def DatumleafProductAdapter :> ProductDeskAdapter { doc /* Datumleaf adapter. Unavailable operations refuse with datumleafExportUnavailable. */ :>> product = "Datumleaf"; }
  part def EndleafProductAdapter :> ProductDeskAdapter { doc /* Endleaf adapter. Unavailable operations refuse with endleafExportUnavailable. */ :>> product = "Endleaf"; }
  part def SyngraphProductAdapter :> ProductDeskAdapter { doc /* Syngraph adapter. Unavailable operations refuse with syngraphFaceUnavailable. Syngraph is the project memory desk: one project desk per project, holding the project map, goals, milestones, risks, decisions and baselines as a graph, changed only by a staged proposal and the owner's own Save, and the Syngraph desk itself reaches MemNet only through the shared gateway. */ :>> product = "Syngraph"; }

  part def ProductDeskRegistry {
    doc /* The SysteMirage product desks that the bridge must cover; VER-120 compares this list with the adapter set. */
    attribute products : String[1..*] = ("SysMLEdge", "Atelier", "Solidleaf", "Copperleaf", "Datumleaf", "Endleaf", "Syngraph");
  }

  port def BridgePathPort {
    doc /* One end of a path between two ends of the bridge. */
  }

  connection def BridgePath {
    doc /* A path between two ends of the bridge (INK-R164). */
    end source : BridgePathPort;
    end target : BridgePathPort;
  }

  part def HumanEnd :> InkmiragianSystem::Component {
    doc /* The human reviews and Saves, and gets flagged differences and feedback. The human is the only one who can Save. The human MAY also ask systemiragian to remote-control a PC application (INK-R165). */
    port fromDesk : BridgePathPort;
    port toSave : BridgePathPort;
    port toApp : BridgePathPort;
  }

  part def AgentEnd :> InkmiragianSystem::Component {
    doc /* The AI agents use the MCP face and act within the same gates: they MAY stage proposals and ask for remote-control operations, and SHALL NOT Save. */
    port toDesk : BridgePathPort;
    port toApp : BridgePathPort;
  }

  part def OnlineDesksEnd :> InkmiragianSystem::Component {
    doc /* The online desks: all seven product desks (SysMLEdge, Atelier, Solidleaf, Copperleaf, Datumleaf, Endleaf and Syngraph), each through its own adapter. systemiragian reaches MemNet only through their adapters and public faces; only the desks use the shared MemNet gateway. Copperleaf is the source of record for the whole PCB design graph, and Solidleaf for the SolidCraft design. */
    attribute desks : String[7] = ("SysMLEdge", "Atelier", "Solidleaf", "Copperleaf", "Datumleaf", "Endleaf", "Syngraph");
    port fromApp : BridgePathPort;
    port toApp : BridgePathPort;
    port fromAgent : BridgePathPort;
    port toHuman : BridgePathPort;
    port fromHuman : BridgePathPort;
    port parts : BridgePathPort;
  }

  port def RemoteAppPort {
    doc /* The one generic remote-app port of systemiragian (INK-R165). systemiragian remote-controls a PC application through it: it opens the application and loads saved desk state into it, runs its operations when the human or an agent asks, and returns results and edits to the host desk as staged proposals. SolidCraftRemoteApp and PcbCraftRemoteApp specialise it, and any future PC application uses it. */
    out item request : String;
    in item reply : String;
    attribute withoutHuman : String[5] = ("read", "loadSavedDeskState", "render", "check", "exportForReview");
    attribute needsHuman : String[1] = ("changeDeskRecord");
  }

  port def SolidCraftRemoteApp :> RemoteAppPort {
    doc /* SolidCraft on the user's PC, remote-controlled through the SolidCraft headless CLI/MCP on a tested version (INK-R79). Solidleaf is its host desk. */
    attribute hostDesk : String = "Solidleaf";
  }

  port def PcbCraftRemoteApp :> RemoteAppPort {
    doc /* PCBCraft on the user's PC, remote-controlled through the PCBCraft headless CLI/MCP on a tested version (INK-R87). Copperleaf is its host desk and the source of record; local PCBCraft files are a working copy. */
    attribute hostDesk : String = "Copperleaf";
  }

  part def PcApplicationsEnd :> InkmiragianSystem::Component {
    doc /* The applications in the user's PC: SolidCraft and PCBCraft now, plus any other PC application through the one generic remote-app port. Their local files are working copies; the host desk holds the record. */
    port remoteApp : RemoteAppPort;
    port solidCraft : SolidCraftRemoteApp;
    port pcbCraft : PcbCraftRemoteApp;
    port toDesk : BridgePathPort;
    port fromDesk : BridgePathPort;
    port fromAgent : BridgePathPort;
    port fromHuman : BridgePathPort;
    port toParts : BridgePathPort;
  }

  part def ProductBridge :> Component {
    part registry : ProductDeskRegistry;
    part sysmledgeDeskAdapter : SysmledgeProductAdapter;
    part atelierDeskAdapter : AtelierProductAdapter;
    part solidleafDeskAdapter : SolidleafProductAdapter;
    part copperleafDeskAdapter : CopperleafProductAdapter;
    part datumleafDeskAdapter : DatumleafProductAdapter;
    part endleafDeskAdapter : EndleafProductAdapter;
    part syngraphDeskAdapter : SyngraphProductAdapter;
    part humanEnd : HumanEnd;
    part agentEnd : AgentEnd;
    part onlineDesksEnd : OnlineDesksEnd;
    part pcApplicationsEnd : PcApplicationsEnd;
    port remoteApp : RemoteAppPort;
  }

  requirement <'INK-R146'> SevenDeskAdapters : InkReq {
    subject bridge : SystemiragianDeskAdapters::ProductBridge;
    attribute requirementId : String = "INK-R146";
    doc /* The Rust build SHALL provide exactly seven initial adapters on one adapter contract, for SysMLEdge, Atelier, Solidleaf, Copperleaf, Datumleaf, Endleaf and Syngraph, each serving desk_status, desk_pull, desk_diff and desk_call (INK-R06 to INK-R11, INK-R33, INK-R38) through that desk's own public face. */
    doc /* Reason: For the Rust build, these requirements replace the adapter stubs of INK-R24 and extend DeskId and the stamp desk values of INK-R18 to every registered product desk; the Node release keeps its current behaviour. In the Rust build, the separate Solidleaf and Copperleaf digest proposal paths use the corresponding product adapter. */
    requirement missingFace { doc /* An operation whose desk face or export does not exist SHALL refuse with that desk's named code before writing any local file, branch or pull request, without falling back to another desk, a local server or MemNet. */ }
    requirement enableLater { doc /* An unavailable operation SHALL be enabled only after the required face exists and its adapter verification passes against that face. */ }
    requirement separateFiles { doc /* SysMLEdge SHALL keep sysml-models/ and sysml-models/.desk-rev; each other product desk SHALL use its own product directory with its own .desk-rev stamp containing the fields of INK-R18. */ }
    requirement consistentSnapshot { doc /* Status, diff and pull SHALL read saved desk state at one revision, excluding unmerged proposals and credentials; an empty export SHALL refuse under INK-R31. */ }
    :>> method = InkmiragianInterfaces::VerificationMethod::test; :>> verifiedBy = ("VER-121", "VER-122", "VER-123", "VER-124", "VER-125", "VER-126", "VER-127"); :>> group = "adapters";
  }

  requirement <'INK-R147'> DeskAdapterCredentials : InkReq {
    subject bridge : SystemiragianDeskAdapters::ProductBridge;
    attribute requirementId : String = "INK-R147";
    doc /* Each adapter SHALL use only the user's own credential for its desk: that desk's key (INK-R30) or the user's account token scoped to that desk (INK-R14, INK-R29), under INK-R16 and INK-R17. */
    requirement credentialIsolation { doc /* No adapter SHALL send another desk's key to a desk. A missing credential SHALL refuse with notLoggedIn; a rejected credential SHALL fail closed under INK-R31. */ }
    requirement datumleafPublicReads { doc /* Datumleaf SHALL remain the exception, with public reads sending no credential as INK-R40 requires. */ }
    :>> method = InkmiragianInterfaces::VerificationMethod::test; :>> verifiedBy = ("VER-121", "VER-122", "VER-123", "VER-124", "VER-125", "VER-126", "VER-127"); :>> group = "adapters";
  }

  requirement <'INK-R148'> DeskAdapterMemNetAccess : InkReq {
    subject bridge : SystemiragianDeskAdapters::ProductBridge;
    attribute requirementId : String = "INK-R148";
    doc /* In the Rust build, every MemNet read or write of systemiragian SHALL go only through the owning desk's adapter to that desk's public face, using that desk's credential rules (INK-R32, INK-R83, INK-R147). Only the desk itself uses the shared MemNet gateway. While the owning desk's face is unavailable, the call SHALL refuse with that desk's code and write nothing. The unavailable codes are sysmledgeFaceUnavailable for SysMLEdge, atelierExportUnavailable for Atelier, solidleafFaceUnavailable for Solidleaf, copperleafFaceUnavailable for Copperleaf, datumleafExportUnavailable for Datumleaf, endleafExportUnavailable for Endleaf and syngraphFaceUnavailable for Syngraph. A non-dry mechanism_digest SHALL send its digest to Solidleaf, and a non-dry circuit_digest (including PCB) or schematic_digest SHALL send its digest to Copperleaf; the owning desk SHALL write that digest straight into its working graph. This digest write is a desk working-graph write, not a proposal, and needs no Save; it SHALL NOT change the desk record. Dry runs SHALL write nothing. If the owning desk is unavailable, the digest write SHALL refuse with that desk's code and write nothing. Validated results and lessons SHALL remain proposals to SysMLEdge (INK-R139, INK-R140). Changes to the desk record SHALL remain human-gated: adapters stage them as proposals, and the PCBCraft Update PCB still requires a human Save (INK-R95, INK-R149). The Rust build SHALL check the owning desk's availability and the own graph before any write. The Node release keeps its direct MemNet behaviour under the desk-only MemNet exception of INK-R142. */
    doc /* Reason: The shared MemNet gateway exists only inside the operator's private network and is never public, so a user's PC cannot reach it. Only the desks use that gateway; systemiragian uses the desks' public faces. No desk adapter has a separate MemNet path. */
    :>> method = InkmiragianInterfaces::VerificationMethod::test; :>> verifiedBy = ("VER-121", "VER-122", "VER-123", "VER-124", "VER-125", "VER-126", "VER-127"); :>> group = "adapters";
  }

  requirement <'INK-R149'> DeskAdapterProposalWrites : InkReq {
    subject bridge : SystemiragianDeskAdapters::ProductBridge;
    attribute requirementId : String = "INK-R149";
    doc /* Every adapter write that changes a desk record, and every lesson write, SHALL be a proposal allowed by INK-R12, INK-R84, INK-R94, INK-R139, INK-R140 or INK-R145, checked against the desk base revision, and every desk Save SHALL remain human-gated under INK-R85. The Rust Solidleaf and Copperleaf adapters SHALL also carry digest writes straight into their desk's working graph under INK-R148; these are not proposals and need no Save. */
    requirement relayGuard { doc /* desk_call SHALL refuse save, commit, merge, direct edit, delete and unknown tools with notReadOnly before connecting (INK-R11, INK-R38). */ }
    :>> method = InkmiragianInterfaces::VerificationMethod::test; :>> verifiedBy = ("VER-121", "VER-122", "VER-123", "VER-124", "VER-125", "VER-126", "VER-127"); :>> group = "adapters";
  }

  requirement <'INK-R150'> RustOnlyDeskAdapters : InkReq {
    subject bridge : SystemiragianDeskAdapters::ProductBridge;
    attribute requirementId : String = "INK-R150";
    doc /* The desk adapters SHALL be built once, in Rust, as part of the RustBehaviourParity work of INK-R142 and the Rust implementation of INK-R34, with no separate Node build-out. */
    doc /* Reason: The new adapter capabilities and refusal codes are named additions for the Rust build alongside the parity rule of INK-R142; refused adapters for missing faces are still built and verified. */
    :>> method = InkmiragianInterfaces::VerificationMethod::test; :>> verifiedBy = ("VER-121", "VER-122", "VER-123", "VER-124", "VER-125", "VER-126", "VER-127"); :>> group = "adapters";
  }

  requirement <'INK-R151'> AdapterForEveryNewDesk : InkReq {
    subject bridge : SystemiragianDeskAdapters::ProductBridge;
    attribute requirementId : String = "INK-R151";
    doc /* Every new SysteMirage product desk SHALL receive exactly one Rust adapter under INK-R146 to INK-R150 when that desk is created, before the desk is made available to users. */
    requirement newDeskWithoutFace { doc /* The new desk SHALL be added to ProductDeskRegistry at creation; if its public face does not yet exist, its adapter SHALL still be registered and SHALL refuse with a desk-specific named code until the face exists. */ }
    requirement newDeskVerification { doc /* Each new adapter SHALL have a verification case covering the four desk operations, credentials, MemNet access through the desk, proposal-only changes to the desk record, and any digest writes into the desk working graph. */ }
    :>> method = InkmiragianInterfaces::VerificationMethod::test; :>> verifiedBy = ("VER-128"); :>> group = "adapters";
  }

  requirement <'INK-R152'> SysmledgeProductDeskAdapter : InkReq {
    subject adapter : SysmledgeProductAdapter;
    attribute requirementId : String = "INK-R152";
    doc /* The SysMLEdge adapter SHALL serve all four desk operations through the SysMLEdge public face as INK-R23 requires: rev_status for revisions, exportDesk for saved files, and the read-only allowlist for desk_call. */
    doc /* Reason: SysMLEdge provides rev_status, exportDesk and read operations over authenticated MCP on HTTPS. */
    requirement relayAllowlist { doc /* SysMLEdge desk_call SHALL allow only rev_status, ask, gql, pin_map and guide. */ }
    :>> method = InkmiragianInterfaces::VerificationMethod::test; :>> verifiedBy = ("VER-121"); :>> group = "adapters";
  }

  requirement <'INK-R153'> AtelierProductDeskAdapter : InkReq {
    subject adapter : AtelierProductAdapter;
    attribute requirementId : String = "INK-R153";
    doc /* The Atelier adapter SHALL serve desk_call through the Atelier public face, using the user's stored Atelier key and, where required, the stored Atelier ticket as in INK-R46. */
    doc /* Reason: Atelier exportProject is limited to project sessions the caller created, requires a host ticket, excludes the shared session and depends on project mode; sync needs a revisioned export available with the user's ordinary desk credential. */
    requirement unavailableSync { doc /* Atelier desk_status, desk_diff and desk_pull SHALL refuse with atelierExportUnavailable and write nothing until its export is available. */ }
    requirement relayAllowlist { doc /* Atelier desk_call SHALL allow only search, read, traverse and changes. */ }
    :>> method = InkmiragianInterfaces::VerificationMethod::test; :>> verifiedBy = ("VER-122"); :>> group = "adapters";
  }

  requirement <'INK-R154'> SolidleafProductDeskAdapter : InkReq {
    subject adapter : SolidleafProductAdapter;
    attribute requirementId : String = "INK-R154";
    doc /* The Solidleaf adapter SHALL use only the Solidleaf public face and SHALL refuse desk_status, desk_pull, desk_diff, desk_call and proposal staging with solidleafFaceUnavailable until that face is deployed and provides the operation. */
    doc /* Reason: Solidleaf currently provides only a local loopback skeleton with development credentials and documents no export; it needs a deployed HTTPS face and a revisioned export. */
    requirement existingIntake { doc /* The Rust Solidleaf adapter SHALL incorporate the proposal staging of INK-R84, INK-R98 and INK-R100 and the mechanism digest writes into Solidleaf's working graph under INK-R148. In the Rust build, mechanism_digest SHALL stage proposals only through this adapter; while it refuses with solidleafFaceUnavailable, the call refuses with solidleafFaceUnavailable and nothing is written to the desk or to MemNet (INK-R142). */ }
    requirement relayAllowlist { doc /* Solidleaf desk_call SHALL allow only rev_status, history, diff, query_slice, query_traverse, query_path and query_bom. */ }
    :>> method = InkmiragianInterfaces::VerificationMethod::test; :>> verifiedBy = ("VER-123"); :>> group = "adapters";
  }

  requirement <'INK-R155'> CopperleafProductDeskAdapter : InkReq {
    subject adapter : CopperleafProductAdapter;
    attribute requirementId : String = "INK-R155";
    doc /* The Copperleaf adapter SHALL use only the Copperleaf public face and SHALL refuse desk_status, desk_pull, desk_diff, desk_call and proposal staging with copperleafFaceUnavailable until that face is deployed and provides the operation. */
    doc /* Reason: Copperleaf currently has no server; it needs its deployed public HTTPS face (INK-R127) with revision, export, read and proposal operations. */
    requirement existingIntake { doc /* The Rust Copperleaf adapter SHALL incorporate the circuit proposal staging of INK-R94 and INK-R95 and the circuit, PCB and schematic digest writes into Copperleaf's working graph under INK-R148. In the Rust build, circuit_digest SHALL stage proposals only through this adapter; while it refuses with copperleafFaceUnavailable, the call refuses with copperleafFaceUnavailable and nothing is written to the desk or to MemNet (INK-R142). */ }
    requirement relayAllowlist { doc /* Copperleaf desk_call SHALL allow only an explicit allowlist of documented read operations, empty until the Copperleaf face exists. */ }
    :>> method = InkmiragianInterfaces::VerificationMethod::test; :>> verifiedBy = ("VER-124"); :>> group = "adapters";
  }

  requirement <'INK-R156'> DatumleafProductDeskAdapter : InkReq {
    subject adapter : DatumleafProductAdapter;
    attribute requirementId : String = "INK-R156";
    doc /* The Datumleaf adapter SHALL serve desk_call through the Datumleaf public face under INK-R39, INK-R40 and INK-R42. */
    doc /* Reason: Datumleaf MCP provides no whole-desk export, and its public GET /export/datumleaf.json, which is off by default, returned 404 when checked; Datumleaf needs to serve that export. */
    requirement unavailableSync { doc /* Datumleaf desk_status, desk_diff and desk_pull SHALL refuse with datumleafExportUnavailable and write nothing until its export is available. The audit sequence of the public export SHALL then serve as the revision. */ }
    requirement relayAllowlist { doc /* Datumleaf desk_call SHALL allow only the 13 public read tools of INK-R40. */ }
    :>> method = InkmiragianInterfaces::VerificationMethod::test; :>> verifiedBy = ("VER-125"); :>> group = "adapters";
  }

  requirement <'INK-R157'> EndleafProductDeskAdapter : InkReq {
    subject adapter : EndleafProductAdapter;
    attribute requirementId : String = "INK-R157";
    doc /* The Endleaf adapter SHALL serve desk_call through the Endleaf public face. */
    doc /* Reason: Endleaf readDocument returns bounded summaries or views and Endleaf provides no source export; it needs a revisioned export of document sources. */
    requirement unavailableSync { doc /* Endleaf desk_status, desk_diff and desk_pull SHALL refuse with endleafExportUnavailable and write nothing until its export is available. */ }
    requirement relayAllowlist { doc /* Endleaf desk_call SHALL allow only guide, getQuota, readDocument, checkDocument and diffDocument. */ }
    :>> method = InkmiragianInterfaces::VerificationMethod::test; :>> verifiedBy = ("VER-126"); :>> group = "adapters";
  }

  requirement <'INK-R158'> SyngraphProductDeskAdapter : InkReq {
    subject adapter : SyngraphProductAdapter;
    attribute requirementId : String = "INK-R158";
    doc /* The Syngraph adapter SHALL use only the Syngraph public face and SHALL refuse desk_status, desk_pull, desk_diff, desk_call and proposal staging with syngraphFaceUnavailable until that face is deployed and provides the operation. */
    doc /* Reason: Syngraph is the project memory desk, one project desk per project, holding the project map, goals, milestones, risks, decisions and baselines as a graph, changed only by a staged proposal and the owner's own Save, and the Syngraph desk itself reaches MemNet only through the shared gateway. Its model describes an MCP face with listProjects, readProject, readElement, readHistory, proposeChange, previewProposal, withdrawProposal, exportMarkdown and saveProject. It currently provides only a local stdio MCP server; it needs a deployed HTTPS face that accepts the user's own Syngraph credential and provides revision, graph read and proposal operations. Markdown export is a boundary format, not the record. */
    requirement relayAllowlist { doc /* Syngraph desk_call SHALL allow only listProjects, readProject, readElement and readHistory. */ }
    :>> method = InkmiragianInterfaces::VerificationMethod::test; :>> verifiedBy = ("VER-127"); :>> group = "adapters";
  }

  requirement <'INK-R159'> SolidCraftLocalBridge : InkReq {
    subject bridge : SystemiragianDeskAdapters::ProductBridge;
    attribute requirementId : String = "INK-R159";
    doc /* SolidCraft SHALL be a PC application of the bridge, remote-controlled through RemoteAppPort, with Solidleaf as the host and source of record for mechanisms, parts and joints through the Solidleaf adapter, and with Datumleaf for read-only parts data through the Datumleaf adapter. Local SolidCraft files are a working copy. */
    doc /* Reason: Builds on mechanism_digest over the SolidCraft headless CLI/MCP with its tested-versions allowlist (INK-R78 to INK-R85, INK-R98 to INK-R100). */
    requirement localReads { doc /* This connection SHALL read the local .sc file and linked files with their hashes, the SolidCraft version and format, and the mechanism facts of INK-R81 through SolidCraftHeadlessPort; URDF remains only an optional cross-check (INK-R82). */ }
    requirement localWrites { doc /* Digest, status, diff and pull SHALL write nothing to SolidCraft documents or linked files. Remote-control operations follow INK-R165: operations that do not change the desk record MAY run without a human, and an edit SHALL return to Solidleaf only as a staged proposal. The working copy SHALL be refreshed only from saved Solidleaf state. desk_pull MAY write returned Solidleaf exchange files and their stamp only to the user's repository. */ }
    requirement deskWrites { doc /* This connection SHALL send changes to the Solidleaf desk record from mechanism results only through the Solidleaf adapter, as proposals requiring a human Save, and SHALL write mechanism digests only through the Solidleaf desk adapter, straight into Solidleaf's working graph without a proposal or a Save (INK-R148). */ }
    requirement partsData { doc /* Parts data SHALL be read only through the Datumleaf read-only allowlist (INK-R40), writing to neither SolidCraft nor Datumleaf. */ }
    requirement openItems { doc /* OPEN: systemiragian does not parse the native .sc format; only solidcraft/107 with SolidCraft CLI 0.77.0 is tested. OPEN: no API for writing Solidleaf state or Datumleaf parts data back into a SolidCraft document, and no mapping from SolidCraft parts to Datumleaf part identifiers, has been proven. */ }
    :>> method = InkmiragianInterfaces::VerificationMethod::test; :>> verifiedBy = ("VER-129"); :>> group = "mechanism-digest";
  }

  requirement <'INK-R160'> PcbCraftLocalBridge : InkReq {
    subject bridge : SystemiragianDeskAdapters::ProductBridge;
    attribute requirementId : String = "INK-R160";
    doc /* PCBCraft SHALL be a PC application of the bridge, remote-controlled through RemoteAppPort. Copperleaf hosts all of the PCB design and is the source of record for the whole PCB design graph; the PCBCraft files on the user's PC are a working copy, not the record. Datumleaf parts data is read through the Datumleaf adapter. */
    doc /* Reason: Builds on circuit_digest over the PCBCraft headless CLI/MCP, netlist-diff read-back, the desk-gated Update PCB and flagged board-only edits (INK-R86 to INK-R96). */
    requirement localReads { doc /* This connection SHALL read the native project folder, project.json or packed .pc archive and, through PcbCraftHeadlessPort, the netlists, BOM and requested renders of INK-R89 and INK-R90; digest, read-back, status, diff and pull are read-only on the PCBCraft project. */ }
    requirement localWrites { doc /* Remote-control operations follow INK-R165. An edit command run in PCBCraft SHALL result in a staged Copperleaf proposal and SHALL NOT change the working copy on disk. The working copy SHALL be refreshed only from saved Copperleaf state, which includes the desk-gated Update PCB of INK-R95 after a human Save. Separately requested fabrication output remains under INK-R96, and desk_pull to the user's repository under INK-R08. */ }
    requirement boardOnly { doc /* This connection SHALL flag board-only edits under INK-R93 and SHALL NOT apply them automatically. */ }
    requirement deskWrites { doc /* This connection SHALL send changes to the Copperleaf desk record from circuit results only through the Copperleaf adapter, as proposals requiring a human Save, and SHALL write circuit and PCB digests only through the Copperleaf desk adapter, straight into Copperleaf's working graph without a proposal or a Save (INK-R148). */ }
    requirement partsData { doc /* Parts data SHALL be read only through the Datumleaf read-only allowlist (INK-R40), writing to neither PCBCraft nor Datumleaf. */ }
    requirement openItems { doc /* OPEN: only the CLI, project and netlist formats in PcbCraftTestedVersions are tested. OPEN: the desk-gated update against a deployed public Copperleaf face is unproven because that face does not exist. OPEN: no mapping from PCBCraft parts or BOM entries to Datumleaf part identifiers, and no API for writing Datumleaf parts data into a PCBCraft project, has been proven. */ }
    :>> method = InkmiragianInterfaces::VerificationMethod::test; :>> verifiedBy = ("VER-130"); :>> group = "circuit-digest";
  }

  verification def <'VER-121'> VerifySysmledgeProductAdapter {
    subject adapter : SysmledgeProductAdapter;
    objective { verify SysmledgeProductDeskAdapter; verify SevenDeskAdapters; verify DeskAdapterCredentials; verify DeskAdapterMemNetAccess; verify DeskAdapterProposalWrites; verify RustOnlyDeskAdapters; }
    doc /* Against a mock SysMLEdge public face, confirm desk_status reports the saved revision, desk_pull writes that revision and its stamp on a desk-pull branch, repeating the pull is a no-op, desk_diff writes nothing, and desk_call returns an allowed read. Confirm only the user's SysMLEdge credential is sent; remove that credential and confirm notLoggedIn, then reject it and confirm a fail-closed refusal with no credential in output. Attempt to relay save and unknown tools: confirm notReadOnly. Confirm an allowed proposal leaves the saved desk revision unchanged. Confirm all MemNet traffic goes only through that desk's adapter to that desk's public face. */
  }

  verification def <'VER-122'> VerifyAtelierProductAdapter {
    subject adapter : AtelierProductAdapter;
    objective { verify AtelierProductDeskAdapter; verify SevenDeskAdapters; verify DeskAdapterCredentials; verify DeskAdapterMemNetAccess; verify DeskAdapterProposalWrites; }
    doc /* Without a usable Atelier export, confirm an allowed desk_call read works and desk_status, desk_pull and desk_diff refuse with atelierExportUnavailable and write nothing. Then, against a mock Atelier public face providing an export, confirm desk_status reports the saved revision, desk_pull writes that revision and its stamp on a desk-pull branch, repeating the pull is a no-op, desk_diff writes nothing, and desk_call returns an allowed read. Confirm only the user's Atelier credential is sent; remove that credential and confirm notLoggedIn, then reject it and confirm a fail-closed refusal with no credential in output. Attempt to relay save and unknown tools: confirm notReadOnly. Confirm an allowed proposal leaves the saved desk revision unchanged. Confirm all MemNet traffic goes only through that desk's adapter to that desk's public face. */
  }

  verification def <'VER-123'> VerifySolidleafProductAdapter {
    subject adapter : SolidleafProductAdapter;
    objective { verify SolidleafProductDeskAdapter; verify SevenDeskAdapters; verify DeskAdapterCredentials; verify DeskAdapterMemNetAccess; verify DeskAdapterProposalWrites; }
    doc /* With the Solidleaf public face absent, run all four desk operations and proposal staging: confirm solidleafFaceUnavailable, no fallback request and no write. In the Rust build, with no Solidleaf public face but with another linked Solidleaf face available, run a non-dry mechanism_digest requesting staging: confirm staging refuses with solidleafFaceUnavailable, no other face receives a proposal, and nothing is written to the desk or to MemNet. Run the same as a dry run: confirm nothing is written. Then, against a mock public face providing all needed operations, confirm desk_status reports the saved revision, desk_pull writes that revision and its stamp on a desk-pull branch, repeating the pull is a no-op, desk_diff writes nothing, and desk_call returns an allowed read. Run a non-dry mechanism_digest without requesting staging: confirm the digest is written straight into Solidleaf's working graph, no proposal is created, no Save is needed and the desk record is unchanged. Run mechanism_digest as a dry run: confirm no write. Confirm only the user's Solidleaf credential is sent; remove that credential and confirm notLoggedIn, then reject it and confirm a fail-closed refusal with no credential in output. Attempt to relay save and unknown tools: confirm notReadOnly. Confirm an allowed proposal leaves the saved desk revision unchanged. Confirm all MemNet traffic goes only through that desk's adapter to that desk's public face. */
  }

  verification def <'VER-124'> VerifyCopperleafProductAdapter {
    subject adapter : CopperleafProductAdapter;
    objective { verify CopperleafProductDeskAdapter; verify SevenDeskAdapters; verify DeskAdapterCredentials; verify DeskAdapterMemNetAccess; verify DeskAdapterProposalWrites; }
    doc /* With the Copperleaf public face absent, run all four desk operations and proposal staging: confirm copperleafFaceUnavailable, no fallback request and no write. In the Rust build, with no Copperleaf public face but with another linked Copperleaf face available, run a non-dry circuit_digest requesting staging: confirm staging refuses with copperleafFaceUnavailable, no other face receives a proposal, and nothing is written to the desk or to MemNet. Run the same as a dry run: confirm nothing is written. Then, against a mock public face providing all needed operations, confirm desk_status reports the saved revision, desk_pull writes that revision and its stamp on a desk-pull branch, repeating the pull is a no-op, desk_diff writes nothing, and desk_call returns an allowed read. Run a non-dry circuit_digest without requesting staging: confirm the digest is written straight into Copperleaf's working graph, no proposal is created, no Save is needed and the desk record is unchanged. Run circuit_digest as a dry run: confirm no write. Confirm only the user's Copperleaf credential is sent; remove that credential and confirm notLoggedIn, then reject it and confirm a fail-closed refusal with no credential in output. Attempt to relay save and unknown tools: confirm notReadOnly. Confirm an allowed proposal leaves the saved desk revision unchanged. Confirm all MemNet traffic goes only through that desk's adapter to that desk's public face. */
  }

  verification def <'VER-125'> VerifyDatumleafProductAdapter {
    subject adapter : DatumleafProductAdapter;
    objective { verify DatumleafProductDeskAdapter; verify SevenDeskAdapters; verify DeskAdapterCredentials; verify DeskAdapterMemNetAccess; verify DeskAdapterProposalWrites; }
    doc /* Without a usable Datumleaf export, confirm an allowed desk_call read works and desk_status, desk_pull and desk_diff refuse with datumleafExportUnavailable and write nothing. Then, against a mock Datumleaf public face providing an export, confirm desk_status reports the saved revision, desk_pull writes that revision and its stamp on a desk-pull branch, repeating the pull is a no-op, desk_diff writes nothing, and desk_call returns an allowed read. Confirm no credential is sent to Datumleaf and prepare_write and submit_write refuse with notReadOnly. Attempt to relay save and unknown tools: confirm notReadOnly. Confirm all MemNet traffic goes only through that desk's adapter to that desk's public face. */
  }

  verification def <'VER-126'> VerifyEndleafProductAdapter {
    subject adapter : EndleafProductAdapter;
    objective { verify EndleafProductDeskAdapter; verify SevenDeskAdapters; verify DeskAdapterCredentials; verify DeskAdapterMemNetAccess; verify DeskAdapterProposalWrites; }
    doc /* Without a usable Endleaf export, confirm an allowed desk_call read works and desk_status, desk_pull and desk_diff refuse with endleafExportUnavailable and write nothing. Then, against a mock Endleaf public face providing an export, confirm desk_status reports the saved revision, desk_pull writes that revision and its stamp on a desk-pull branch, repeating the pull is a no-op, desk_diff writes nothing, and desk_call returns an allowed read. Confirm only the user's Endleaf credential is sent; remove that credential and confirm notLoggedIn, then reject it and confirm a fail-closed refusal with no credential in output. Attempt to relay save and unknown tools: confirm notReadOnly. Confirm an allowed proposal leaves the saved desk revision unchanged. Confirm all MemNet traffic goes only through that desk's adapter to that desk's public face. */
  }

  verification def <'VER-127'> VerifySyngraphProductAdapter {
    subject adapter : SyngraphProductAdapter;
    objective { verify SyngraphProductDeskAdapter; verify SevenDeskAdapters; verify DeskAdapterCredentials; verify DeskAdapterMemNetAccess; verify DeskAdapterProposalWrites; }
    doc /* With the Syngraph public face absent, run all four desk operations and proposal staging: confirm syngraphFaceUnavailable, no fallback request and no write. Then, against a mock public face providing all needed operations, confirm desk_status reports the saved revision, desk_pull writes that revision and its stamp on a desk-pull branch, repeating the pull is a no-op, desk_diff writes nothing, and desk_call returns an allowed read. Confirm only the user's Syngraph credential is sent; remove that credential and confirm notLoggedIn, then reject it and confirm a fail-closed refusal with no credential in output. Attempt to relay save and unknown tools: confirm notReadOnly. Confirm an allowed proposal leaves the saved desk revision unchanged. Confirm all MemNet traffic goes only through that desk's adapter to that desk's public face. */
  }


  requirement <'INK-R161'> DatumleafPartsPath : InkReq {
    subject bridge : SystemiragianDeskAdapters::ProductBridge;
    attribute requirementId : String = "INK-R161";
    doc /* SolidCraft parts and PCBCraft parts and BOMs SHALL be resolved read-only against Datumleaf through the Datumleaf adapter, on the path appToDatumleafParts. A part that Datumleaf does not hold SHALL be returned as a flagged difference, and nothing SHALL be written to Datumleaf, SolidCraft or PCBCraft. */
    doc /* Reason: Datumleaf is the read-only parts dictionary (INK-R39, INK-R40). */
    :>> method = InkmiragianInterfaces::VerificationMethod::test; :>> verifiedBy = ("VER-131", "VER-132"); :>> group = "adapters";
  }

  requirement <'INK-R162'> SolidleafReturnToSolidCraft : InkReq {
    subject bridge : SystemiragianDeskAdapters::ProductBridge;
    attribute requirementId : String = "INK-R162";
    doc /* Saved Solidleaf state SHALL be returned toward SolidCraft as a read-only file or report for the user, on the path deskToApp, and SHALL NOT be written into a SolidCraft document. */
    requirement openWriteApi { doc /* OPEN: SolidCraft has no known write API for loading saved Solidleaf state into a SolidCraft document. */ }
    :>> method = InkmiragianInterfaces::VerificationMethod::test; :>> verifiedBy = ("VER-132"); :>> group = "mechanism-digest";
  }

  requirement <'INK-R163'> DeskGraphReadsAndProposalStaging : InkReq {
    subject bridge : SystemiragianDeskAdapters::ProductBridge;
    attribute requirementId : String = "INK-R163";
    doc /* Each desk adapter SHALL read the saved desk state as a graph (nodes and typed edges at one revision) and SHALL stage proposals, in addition to file export, pull and diff. The Rust Solidleaf and Copperleaf adapters SHALL also carry digest writes into their desk's working graph as INK-R148 states. It SHALL expose no Save, commit or merge. An adapter whose face cannot provide a graph read or proposal staging SHALL refuse that operation with the desk's named code and write nothing. */
    :>> method = InkmiragianInterfaces::VerificationMethod::test; :>> verifiedBy = ("VER-131"); :>> group = "adapters";
  }

  requirement <'INK-R164'> FourEndsAndPaths : InkReq {
    subject bridge : SystemiragianDeskAdapters::ProductBridge;
    attribute requirementId : String = "INK-R164";
    doc /* The root part shall hold the four ends HumanEnd, AgentEnd, OnlineDesksEnd and PcApplicationsEnd, and the paths appToDesk, deskToApp, agentToDesk, agentToApp, humanToApp, deskToHuman, humanToSave and appToDatumleafParts. */
    requirement ends { doc /* HumanEnd: the human reviews and Saves and gets flagged differences and feedback, and is the only one who can Save. AgentEnd: the AI agents use the MCP face within the same gates. OnlineDesksEnd: all seven desks through their adapters; systemiragian reaches MemNet only through those adapters, and only the desks use the shared MemNet gateway. PcApplicationsEnd: SolidCraft and PCBCraft, and any other PC application through RemoteAppPort. */ }
    requirement paths { doc /* appToDesk carries application results and edits to the host desk as staged proposals. deskToApp loads saved desk state into the application and returns desk state toward it. agentToDesk carries agent desk reads and proposals. agentToApp carries digests and agent remote-control requests. humanToApp carries human remote-control requests. deskToHuman carries flagged differences and feedback. humanToSave carries the human Save. appToDatumleafParts resolves application parts read-only against Datumleaf. */ }
    :>> method = InkmiragianInterfaces::VerificationMethod::inspection; :>> verifiedBy = ("VER-132"); :>> group = "shape";
  }

  requirement <'INK-R165'> RemoteControlOfPcApplications : InkReq {
    subject bridge : SystemiragianDeskAdapters::ProductBridge;
    attribute requirementId : String = "INK-R165";
    doc /* systemiragian SHALL remote-control the PC applications through the one generic remote-app port RemoteAppPort. For PCBCraft, the Copperleaf desk hosts all of the design and is the source of record, and the PCBCraft files on the user's PC are a working copy. SolidCraft follows the same pattern with Solidleaf as host, and any future PC application uses the same port. */
    requirement control { doc /* When the human or an agent asks, systemiragian SHALL open the application, load saved desk state into it, run its operations (render, check, export and edit commands) and return results and edits to the host desk as staged proposals. Save SHALL remain human-only. */ }
    requirement withoutHuman { doc /* Without a human, remote control MAY read, load saved desk state, render, check, and export for review. */ }
    requirement needsHuman { doc /* Anything that changes the desk record SHALL need a human. An edit command run in the application SHALL result in a staged proposal and SHALL NOT change the desk record; the working copy SHALL be refreshed only from saved desk state. */ }
    requirement updatePcb { doc /* The desk-gated Update PCB of INK-R95 stays: its preview is staged as a proposal, and it refreshes the PCBCraft working copy only after a human has saved that proposal. */ }
    requirement surfaces { doc /* OPEN: an operation the application's control surface cannot do yet is not supported and is listed as an open item, including loading a desk graph into SolidCraft and running edit commands in SolidCraft or PCBCraft. */ }
    :>> method = InkmiragianInterfaces::VerificationMethod::test; :>> verifiedBy = ("VER-132", "VER-133"); :>> group = "adapters";
  }

  requirement <'INK-R166'> NoGatewayOrPrivateNetworkDependency : InkReq {
    subject bridge : SystemiragianDeskAdapters::ProductBridge;
    attribute requirementId : String = "INK-R166";
    doc /* The Rust build of systemiragian SHALL carry no MemNet gateway address and no MemNet gateway credential in its binary, configuration, environment variables, default URLs, tool inputs or stored files, and SHALL NOT accept or read either one. It SHALL NOT depend on a private network or a VPN of the operator or of the user. Every network target used for a MemNet read or write SHALL be the public face of the owning desk, reached through that desk's adapter. The only other outbound targets SHALL be those separately allowed by INK-R32: the public account service, the public GitHub Releases and download hosts for the npm wrapper, and the feedback server the user configures. Local loopback-only pages that systemiragian serves on the user's PC are not MemNet targets. */
    doc /* Reason: The shared MemNet gateway exists only inside the operator's private network and is never public, so a user's PC cannot reach it. Only the desks use that gateway; systemiragian uses the desks' public faces. */
    :>> method = InkmiragianInterfaces::VerificationMethod::test; :>> verifiedBy = ("VER-134"); :>> group = "security";
  }

  verification def <'VER-119'> VerifyBidirectionalLocalBridge {
    subject bridge : SystemiragianDeskAdapters::ProductBridge;
    objective { verify InkmiragianSystem::SystemiragianLocalBridge; verify InkmiragianSystem::BidirectionalBridge; }
    doc /* With mock desk faces, request proposals from all three existing digests: confirm schematic_digest and circuit_digest go only through the Copperleaf adapter and mechanism_digest only through the Solidleaf adapter, each as an unsaved proposal, and that dry runs send nothing. In the Rust build, with no Solidleaf public face but with another linked Solidleaf face available, run a non-dry mechanism_digest requesting staging: confirm staging refuses with solidleafFaceUnavailable, no other face receives a proposal, and nothing is written to the desk or to MemNet. Run the same as a dry run: confirm nothing is written. In the Rust build, with no Copperleaf public face but with another linked Copperleaf face available, run a non-dry circuit_digest requesting staging: confirm staging refuses with copperleafFaceUnavailable, no other face receives a proposal, and nothing is written to the desk or to MemNet. Run the same as a dry run: confirm nothing is written. Run desk_status, desk_diff and desk_pull for each desk: confirm available desks return their state and unavailable desks return their named refusal. Confirm no documents tool exists and documentsDigestMissing names Endleaf as the suggested target. Confirm all MemNet traffic uses only the owning desks' adapters. In the Rust build, run non-dry writes of all three digests without requesting staging (schematic_digest after Rust schematic parity): confirm that mechanism goes straight into Solidleaf's working graph and circuit and schematic go straight into Copperleaf's working graph, with no proposal, no Save and no change to the desk record. Make each owning desk unavailable: confirm refusal with its code and no write. */
  }

  verification def <'VER-120'> VerifyEveryDeskReachable {
    subject bridge : SystemiragianDeskAdapters::ProductBridge;
    objective { verify InkmiragianSystem::EveryDeskReachable; }
    doc /* Compare ProductDeskRegistry with the adapter set; the check fails and names any desk with no adapter or more than one. Confirm it passes with all seven desks; remove each adapter in turn and confirm it fails; add an eighth registered desk without an adapter and confirm it fails. Confirm desks_list shows all seven with availability and refusal codes, and a request to a registered desk without an adapter refuses with deskAdapterMissing. */
  }

  verification def <'VER-128'> VerifyAdapterForEveryNewDesk {
    subject bridge : SystemiragianDeskAdapters::ProductBridge;
    objective { verify AdapterForEveryNewDesk; }
    doc /* Create a test product desk in the registry: confirm the release check fails while it has no adapter. Register one Rust adapter before making the desk available, with no face yet: confirm four operations refuse with its named code. Enable a mock face and run its adapter verification for the four operations, its own credential, MemNet access through the desk, proposal-only changes to the desk record, and any digest writes into the desk working graph. Inspect the change and confirm no Node adapter was added. */
  }

  verification def <'VER-129'> VerifySolidCraftBridgeInterface {
    subject bridge : SystemiragianDeskAdapters::ProductBridge;
    objective { verify SolidCraftLocalBridge; }
    doc /* Run mechanism_digest on a tested SolidCraft fixture with mock Solidleaf and Datumleaf faces: confirm parts and joints are read, proposals go only to the Solidleaf adapter, and parts data uses only Datumleaf read-only operations. Make the Solidleaf adapter refuse with solidleafFaceUnavailable and run a non-dry mechanism_digest requesting staging: confirm solidleafFaceUnavailable and that nothing is written to Solidleaf or to MemNet. Confirm the .sc and linked files remain unchanged after digest, status, diff and pull. Confirm an untested version refuses with unpinnedSolidcraft, MemNet uses only the Solidleaf adapter, the mechanism digest is written straight into Solidleaf's working graph without a proposal or a Save, and no desk record is saved. */
  }

  verification def <'VER-130'> VerifyPcbCraftBridgeInterface {
    subject bridge : SystemiragianDeskAdapters::ProductBridge;
    objective { verify PcbCraftLocalBridge; }
    doc /* Run circuit_digest and read-back on a tested PCBCraft fixture with mock Copperleaf and Datumleaf faces: confirm circuits, boards and BOM are read, netlist differences and board-only edits reach the Copperleaf adapter, parts data uses only Datumleaf read-only operations, and the local project is unchanged. Make the Copperleaf adapter refuse with copperleafFaceUnavailable and run a non-dry circuit_digest readBack: confirm copperleafFaceUnavailable and that nothing is written to Copperleaf or to MemNet. Request Update PCB before human Save and confirm forwardUpdateNotSaved; repeat after human Save and confirm one update. Confirm MemNet uses only the Copperleaf adapter, the circuit digest is written straight into Copperleaf's working graph without a proposal or a Save, and no desk record is saved. */
  }


  verification def <'VER-131'> VerifyEveryDeskId {
    subject bridge : SystemiragianDeskAdapters::ProductBridge;
    objective { verify SevenDeskAdapters; verify InkmiragianSystem::EveryDeskReachable; verify DeskGraphReadsAndProposalStaging; verify DeskAdapterProposalWrites; verify DeskAdapterMemNetAccess; verify DatumleafPartsPath; }
    doc /* For every DeskId entry (sysmledge, atelier, solidleaf, copperleaf, datumleaf, endleaf, syngraph), confirm desks_list lists it with its adapter status, its saved state is read back as a graph, every change to a desk record and every lesson write is a proposal that only a human can save, each non-dry digest write goes straight into the owning desk's working graph without a proposal or a Save, and any MemNet access goes only through the owning desk's adapter. Include SolidCraft with Solidleaf, PCBCraft with Copperleaf, and Datumleaf parts. Fail if any DeskId entry is missing, unlisted, not read back as a graph, allows a write other than a human-gated proposal, or reaches MemNet other than through the owning desk's adapter. */
  }

  verification def <'VER-132'> VerifyFourEndsAndPaths {
    subject root : InkmiragianSystem::inkmiragian;
    objective { verify FourEndsAndPaths; verify InkmiragianRequirements::LocalDesk; }
    doc /* Inspect the root part: confirm the four ends humanEnd, agentEnd, onlineDesksEnd and pcApplicationsEnd are present and reachable, and that the paths appToDesk, deskToApp, agentToDesk, agentToApp, humanToApp, deskToHuman, humanToSave and appToDatumleafParts each exist, including the remote-control paths deskToApp, agentToApp, humanToApp and appToDesk. Fail if any end or any path is missing. Confirm the root purpose text is exactly: systemiragian is the bridge between the human, the AI agents, the online desks, and the applications in the user's PC. */
  }

  verification def <'VER-134'> VerifyNoGatewayOrPrivateNetworkDependency {
    subject bridge : SystemiragianDeskAdapters::ProductBridge;
    objective { verify NoGatewayOrPrivateNetworkDependency; }
    doc /* On each release target, scan the Rust binary and its strings, the default and example configuration, every environment variable name the build reads, and every default URL: confirm there is no MemNet gateway address, no MemNet gateway credential, no gateway configuration or environment variable, and no private-network or VPN setting. Inspect the dependencies and packaging: confirm no VPN or private-network client is required. On a clean environment with no private network and no VPN, run all three digests, graph_view, lesson storage and retrieval, and lesson transfer against mock public desk faces, recording every outbound connection: confirm that every network target of these operations is the owning desk's public face and that redirects and fallbacks reach no other target. In a separate run, confirm that the only other outbound connections are the account, release-download and configured feedback targets allowed by INK-R32. */
  }

  verification def <'VER-133'> VerifyRemoteControlOfPcApplications {
    subject bridge : SystemiragianDeskAdapters::ProductBridge;
    objective { verify RemoteControlOfPcApplications; verify SolidCraftLocalBridge; verify PcbCraftLocalBridge; }
    doc /* With mock Copperleaf and Solidleaf faces, ask as an agent and as the human to read, load saved desk state, render, check and export for review: confirm these run without a human and change no desk record. Run an edit command in PCBCraft: confirm the result is a staged Copperleaf proposal, the working copy on disk is unchanged, and the working copy is refreshed only from saved Copperleaf state. Confirm Update PCB still refuses forwardUpdateNotSaved before a human Save. Confirm no operation Saves a desk. Record as open any operation the PCBCraft or SolidCraft control surface cannot do. */
  }

}

