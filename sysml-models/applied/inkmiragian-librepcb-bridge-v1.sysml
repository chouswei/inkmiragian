/*
  inkmiragian -- circuit_digest through local LibrePCB headless CLI.
  Model-first slice following the mechanism_digest pattern.
*/

package InkmiragianCircuitInterfaces {
  private import ScalarValues::*;
  private import InkmiragianInterfaces::*;

  enum def CircuitOperation { enum digest; enum readBack; }
  enum def CircuitRefusalCode {
    enum librepcbNotFound;
    enum unpinnedLibrepcb;
    enum unknownFormatVersion;
    enum unsupportedFormat;
    enum displayUnavailable;
    enum librepcbFailed;
    enum sourceChanged;
    enum docKeyConflict;
    enum pendingProposalConflict;
    enum schemaMissing;
    enum graphExceedsCap;
    enum unauthenticatedEndpoint;
    enum nonTailnetRemoteHost;
    enum staleDeskBase;
    enum saveForbidden;
  }
  enum def CircuitExtraNodeKind {
    doc /* Added beside the existing SchematicNodeKind circuit labels (INK-R89). */
    enum CircuitBoard; enum CircuitPlacement; enum CircuitBomEntry; enum CircuitRender; enum CircuitFinding;
  }
  enum def CircuitExtraEdgeKind {
    enum hasBoard; enum placementOn; enum placementOf; enum bomLists; enum renderOf; enum findingOn;
  }
  enum def CircuitFindingKind {
    enum unplacedComponent; enum orphanBoardDevice; enum deviceMismatch; enum unconnectedCopper;
    enum deskConflict; enum ercFinding; enum drcFinding; enum missingArtifact; enum checkUnavailable;
  }
  enum def ManufacturingAssessment { enum notAssessed; }

  attribute def LibrePcbTestedVersions {
    doc /* Explicit compatibility allowlists shipped with inkmiragian; changed only by a tested inkmiragian release (INK-R87). */
    attribute cliVersions : String[1..*] = ("2.1.1");
    attribute fileFormatVersions : String[1..*] = ("2");
  }
  attribute testedLibrePcbVersions : LibrePcbTestedVersions;

  attribute def CircuitDigestInput {
    doc /* Input of circuit_digest and inkmiragian circuit digest. No credential field (INK-R86). */
    attribute filePath : String;
    attribute docKey : String;
    attribute operation : CircuitOperation = CircuitOperation::digest;
    attribute memnetEndpoint : String[0..1];
    attribute session : String[0..1];
    attribute dryRun : Boolean = true;
    attribute prune : Boolean = false;
    attribute includeStep : Boolean = false;
    attribute stageToCopperleaf : Boolean = false;
    attribute copperleafProject : String[0..1];
    attribute includeRenders : Boolean = false;
    attribute exportFabricationTo : String[0..1];
  }
  attribute def CircuitFinding {
    attribute findingKind : CircuitFindingKind;
    attribute affectedKeys : String[0..*];
    attribute detail : String;
  }
  attribute def CircuitDiffEntry {
    attribute changeKind : String; /* added, removed or changed */
    attribute elementKey : String;
    attribute beforeValue : String[0..1];
    attribute afterValue : String[0..1];
  }
  attribute def CopperleafCircuitProposal {
    doc /* Proposal only; a human saves it on Copperleaf (INK-R92, INK-R94). */
    attribute projectId : String;
    attribute baseRev : String;
    attribute docKey : String;
    attribute sourceSha256 : String;
    attribute canonicalGraphHash : String;
    attribute librepcbVersion : String;
    attribute fileFormatVersion : String;
    attribute circuitSnapshot : String;
    attribute boardSnapshot : String;
    attribute bomSnapshot : String;
    attribute changes : CircuitDiffEntry[0..*];
    attribute findings : CircuitFinding[0..*];
    attribute renderSha256 : String[0..*];
    attribute includedRenders : String[0..*];
    attribute manufacturingAssessment : ManufacturingAssessment = ManufacturingAssessment::notAssessed;
    attribute humanSaveRequired : Boolean = true;
  }
  attribute def CircuitDigestResult {
    attribute dryRun : Boolean;
    attribute sourceSha256 : String;
    attribute canonicalGraphHash : String;
    attribute librepcbVersion : String;
    attribute fileFormatVersion : String;
    attribute noop : Boolean;
    attribute nodeCounts : String[0..*];
    attribute edgeCounts : String[0..*];
    attribute findings : CircuitFinding[0..*];
    attribute renderSha256 : String[0..*];
    attribute stagedProposalId : String[0..1];
    attribute stagedBaseRev : String[0..1];
    attribute manufacturingAssessment : ManufacturingAssessment = ManufacturingAssessment::notAssessed;
  }

  item def LibrePcbCommand { attribute arguments : String[1..*]; }
  item def LibrePcbOutput { attribute exitCode : Integer; attribute outputFiles : String[0..*]; attribute messages : String[0..*]; }
  item def CircuitGraphBatch { attribute docKey : String; attribute canonicalGraphHash : String; attribute payload : String; }
  item def CircuitGraphAck { attribute written : Integer; }
  item def CopperleafCircuitStage { attribute proposal : CopperleafCircuitProposal; }
  item def CopperleafCircuitReply { attribute proposalId : String[0..1]; attribute currentRev : String; attribute savedSnapshot : String[0..1]; }

  port def LibrePcbHeadlessPort {
    doc /* Local argument-list invocation of a tested librepcb-cli (INK-R86, INK-R87). */
    attribute testedCliVersions : String[1..*] = testedLibrePcbVersions.cliVersions;
    attribute testedFileFormatVersions : String[1..*] = testedLibrePcbVersions.fileFormatVersions;
    out item command : LibrePcbCommand;
    in item result : LibrePcbOutput;
  }
  port def CircuitMemNetPort {
    out item graphBatch : CircuitGraphBatch;
    in item graphAck : CircuitGraphAck;
  }
  port def CopperleafCircuitStagePort {
    doc /* Read the saved baseline and stage proposals; no Save operation (INK-R94). */
    out item stageRequest : CopperleafCircuitStage;
    in item stageReply : CopperleafCircuitReply;
  }
  action def CircuitDigest {
    doc /* Local LibrePCB digest into the user MemNet and optional Copperleaf read-back proposal (INK-R86 to INK-R96). */
    in input : CircuitDigestInput;
    out result : CircuitDigestResult;
  }
}

package InkmiragianCircuitRequirements {
  private import ScalarValues::*;
  private import InkmiragianInterfaces::*;
  private import InkmiragianRequirements::*;
  private import InkmiragianCircuitInterfaces::*;

  requirement <'INK-R86'> CircuitDigestTool : InkReq {
    subject digester : CircuitDigest;
    attribute requirementId : String = "INK-R86";
    doc /* inkmiragian SHALL use LibrePCB as its circuit bridge and SHALL expose circuit_digest as its ninth MCP tool and inkmiragian circuit digest <file> as the CLI command with the same result, for native LibrePCB .lpp projects and .lppz archives. */
    doc /* Reason: LibrePCB replaces the hosted KiCad render route; it runs on any user PC beside inkmiragian. */
    requirement defaults {
      doc /* circuit_digest SHALL default dryRun to true, prune to false and operation to digest; operation readBack SHALL stage the read-back difference on Copperleaf. */
      doc /* Reason: Keeps previews harmless. */
    }
    requirement dryRun {
      doc /* With dryRun true, circuit_digest SHALL read local project files and run only local LibrePCB export, return the planned result, delete its temporary files, and make no MemNet or desk connection. */
      doc /* Reason: Lets the user inspect a digest before anything leaves the PC. */
    }
    requirement existingReaders {
      doc /* schematic_digest and the schematic-digest package readers, including the Eagle / Fusion reader, SHALL remain unchanged (INK-R48 to INK-R58). */
      doc /* Reason: Existing readers do not conflict with the LibrePCB bridge. */
    }
    requirement process {
      doc /* circuit_digest SHALL invoke librepcb-cli as a separate process with an argument list and no shell, SHALL never pass --save, --remove-other-boards or --set-default-variant, SHALL write exports to a temporary directory outside the project through --outdir, and SHALL remove that directory afterwards. */
      doc /* Reason: LibrePCB is GPL-licensed; user projects and their own output directories stay unchanged. */
    }
    requirement display {
      doc /* On Linux without a usable display, circuit_digest SHALL run librepcb-cli through xvfb-run when available; otherwise it SHALL refuse with displayUnavailable and explain how to provide a display. */
      doc /* Reason: LibrePCB CLI requires an X server on Linux. */
    }
    :>> method = InkmiragianInterfaces::VerificationMethod::test;
    :>> verifiedBy = ("VER-55");
    :>> group = "circuit-digest";
  }

  requirement <'INK-R87'> PinnedLibrePcbRuntime : InkReq {
    subject digester : CircuitDigest;
    attribute requirementId : String = "INK-R87";
    doc /* circuit_digest SHALL refuse before any MemNet or desk write, librepcbNotFound, unpinnedLibrepcb or unknownFormatVersion, when librepcb-cli is missing, when its --version output does not exactly match a tested CLI version, or when the project .librepcb-project version does not exactly match a tested file format version. */
    doc /* Reason: Matches the SolidCraft tested-version policy; older LibrePCB formats are migrated in memory when opened. */
    requirement updates {
      doc /* Only a tested release of inkmiragian SHALL change the tested LibrePCB CLI and file format allowlists. */
      doc /* Reason: Prevents callers or upstream releases from enabling untested versions. */
    }
    requirement missingInstall {
      doc /* The librepcbNotFound refusal SHALL tell the user to install a tested LibrePCB version on the PC running inkmiragian. */
      doc /* Reason: Users without LibrePCB need a clear next step. */
    }
    :>> method = InkmiragianInterfaces::VerificationMethod::test;
    :>> verifiedBy = ("VER-56");
    :>> group = "circuit-digest";
  }

  requirement <'INK-R88'> LibrePcbInputFormats : InkReq {
    subject digester : CircuitDigest;
    attribute requirementId : String = "INK-R88";
    doc /* circuit_digest SHALL accept KiCad or EasyEDA designs only after the user has recreated or converted them into a native LibrePCB project, and SHALL return unsupportedFormat for a direct KiCad (.kicad_pro, .kicad_sch, .kicad_pcb) or EasyEDA Pro (.epru, .epro2) input, with no MemNet or desk write. */
    doc /* Reason: LibrePCB 2.1.1 CLI has no project import command; its GUI imports EAGLE projects and KiCad and EAGLE libraries, not KiCad or EasyEDA projects. */
    requirement eagle {
      doc /* circuit_digest SHALL read a LibrePCB project that the user imported from EAGLE through the LibrePCB GUI as an ordinary native LibrePCB project. */
      doc /* Reason: No separate import step is needed after that conversion. */
    }
    requirement noFallback {
      doc /* circuit_digest SHALL NOT invoke KiCad or any hosted KiCad renderer as a fallback. */
      doc /* Reason: The local LibrePCB bridge replaces that route. */
    }
    :>> method = InkmiragianInterfaces::VerificationMethod::test;
    :>> verifiedBy = ("VER-56");
    :>> group = "circuit-digest";
  }

  requirement <'INK-R89'> CircuitGraphPayload : InkReq {
    subject digester : CircuitDigest;
    attribute requirementId : String = "INK-R89";
    doc /* circuit_digest SHALL build the circuit graph from circuit/circuit.lp, the shared circuit of every LibrePCB schematic and board, emitting sheets, parts, symbols, pins, nets and pin-to-net edges under the existing SchematicNodeKind and SchematicEdgeKind names (INK-R50), plus each board, its placements and footprints, BOM entries per assembly variant from LibrePCB BOM CSV, and the edges between them. */
    doc /* Reason: LibrePCB 2.1.1 exports only an IPC D-356A PCB test netlist; the native circuit S-expression holds the complete logical connectivity. */
    requirement identity {
      doc /* circuit_digest SHALL prefix every node key with docKey and identify parts and nets by the LibrePCB component and net UUIDs, and boards by their project-relative board path. */
      doc /* Reason: Designators and net names can change while the elements remain the same. */
    }
    requirement parse {
      doc /* circuit_digest SHALL treat native project files as data, reject archive or index paths that leave the project directory, and refuse with librepcbFailed when LibrePCB cannot open the project. */
      doc /* Reason: Projects can come from other people. */
    }
    requirement bom {
      doc /* circuit_digest SHALL generate its exports with a bridge-supplied --jobs file passed together with --run-jobs, using LibrePCB BOM, graphics, netlist and optional 3D model output jobs. */
      doc /* Reason: The direct export options of librepcb-cli are deprecated, and a project may define no output jobs of its own. */
    }
    requirement traversal {
      doc /* The circuit graph SHALL support traversal from a part to its pins, nets, sheets, board placements and BOM entries, and from a net to every connected pin. */
      doc /* Reason: Graph traversal is the main way agents use the digest. */
    }
    :>> method = InkmiragianInterfaces::VerificationMethod::test;
    :>> verifiedBy = ("VER-57");
    :>> group = "circuit-digest";
  }

  requirement <'INK-R90'> CircuitRenders : InkReq {
    subject digester : CircuitDigest;
    attribute requirementId : String = "INK-R90";
    doc /* circuit_digest SHALL export schematic and board renders as PDF or PNG through LibrePCB graphics output jobs and, when requested, STEP through the 3D model output job, and SHALL store each artifact in the user MemNet linked to its circuit document or sheet. */
    doc /* Reason: Agents and Copperleaf then receive renders without calling a hosted renderer or opening local CAD files. */
    requirement optional {
      doc /* When an optional render or STEP export fails, circuit_digest SHALL keep the connectivity graph and record a missingArtifact warning naming the failed output. */
      doc /* Reason: An optional view should not discard a valid circuit. */
    }
    requirement offline {
      doc /* Agents SHALL read stored graphs and renders from the user MemNet; regeneration SHALL require the user PC to run inkmiragian. */
      doc /* Reason: The platform does not keep a hosted circuit renderer. */
    }
    :>> method = InkmiragianInterfaces::VerificationMethod::test;
    :>> verifiedBy = ("VER-57");
    :>> group = "circuit-digest";
  }

  requirement <'INK-R91'> CircuitMemNetWrite : InkReq {
    subject digester : CircuitDigest;
    attribute requirementId : String = "INK-R91";
    doc /* circuit_digest SHALL write to the user MemNet over local loopback or an authenticated tailnet HTTPS endpoint using the transport and credential rules of INK-R83, SHALL refuse with graphExceedsCap before writing when the graph exceeds the target session row cap, and SHALL refuse with schemaMissing when the target session lacks a required node label. */
    doc /* Reason: Any user can run the bridge locally while agents query that user graph over the tailnet. */
    requirement prune {
      doc /* circuit_digest SHALL touch only nodes of its own docKey; when that docKey belongs to another reader or another LibrePCB project it SHALL refuse with docKeyConflict; it SHALL delete stale nodes only with prune true. */
      doc /* Reason: Protects graphs written by schematic_digest and other documents. */
    }
    requirement provenance {
      doc /* circuit_digest SHALL record the LibrePCB CLI version, the file format version, the SHA-256 of the .lpp file, .librepcb-project and every project document and project-library file read, and a canonical graph hash; identical inputs and requested outputs SHALL be a no-op for each destination that already holds that digest. */
      doc /* Reason: Content hashes make repeated digests idempotent across destinations. */
    }
    requirement changed {
      doc /* circuit_digest SHALL refuse with sourceChanged before any MemNet or desk write when the source hash differs between the start and the end of local export. */
      doc /* Reason: Prevents mixing two saves of the same project. */
    }
    requirement privacy {
      doc /* circuit_digest SHALL expose no credentials in inputs, results, logs or errors, and SHALL send no absolute local path or repository data (INK-R17, INK-R21). */
      doc /* Reason: Keeps local files and credentials on the user PC. */
    }
    :>> method = InkmiragianInterfaces::VerificationMethod::test;
    :>> verifiedBy = ("VER-58");
    :>> group = "circuit-digest";
  }

  requirement <'INK-R92'> CircuitReadBack : InkReq {
    subject digester : CircuitDigest;
    attribute requirementId : String = "INK-R92";
    doc /* After the user saves in LibrePCB, when the user or an agent invokes circuit_digest with operation readBack, inkmiragian SHALL export the current circuit connectivity, board placements, BOM and renders, compare the connectivity, boards and BOM with the last human-saved circuit digest of that docKey on the Copperleaf desk, and stage every added, removed and changed element as one Copperleaf proposal under the user own desk key. */
    doc /* Reason: The saved desk digest is the baseline; the user or an agent starts read-back after saving. */
    requirement baseline {
      doc /* The Copperleaf proposal SHALL carry the normalized circuit, board and BOM snapshot, its source hash and canonical graph hash; that snapshot SHALL become the next baseline only when a human saves the proposal on Copperleaf. */
      doc /* Reason: An unsaved or rejected proposal must not hide later edits. */
    }
    requirement initialDigest {
      doc /* When Copperleaf holds no saved digest for the docKey, circuit_digest SHALL propose the whole digest as the initial circuit. */
      doc /* Reason: Defines the first read-back. */
    }
    requirement empty {
      doc /* When there is no difference and no new mismatch, circuit_digest SHALL stage nothing; repeating the same read-back while the same proposal is pending SHALL reuse that proposal or return it unchanged. */
      doc /* Reason: Avoids duplicate proposals. */
    }
    requirement pending {
      doc /* When a different pending read-back proposal exists for the same docKey, circuit_digest SHALL leave it intact and report pendingProposalConflict with both proposal details to the caller, without staging a competing proposal. */
      doc /* Reason: A human still decides on the earlier proposal. */
    }
    :>> method = InkmiragianInterfaces::VerificationMethod::test;
    :>> verifiedBy = ("VER-59");
    :>> group = "circuit-digest";
  }

  requirement <'INK-R93'> CircuitMismatches : InkReq {
    subject digester : CircuitDigest;
    attribute requirementId : String = "INK-R93";
    doc /* circuit_digest SHALL record every detected mismatch as a CircuitFinding node linked to the affected elements and include it in the Copperleaf read-back proposal, and SHALL retain that finding until a later digest shows the mismatch resolved and a human saves that digest. */
    doc /* Reason: Mismatches must remain visible on the desk and never be dropped. */
    requirement shared {
      doc /* circuit_digest SHALL treat one LibrePCB circuit as the single connectivity source shared by all schematics and boards, with no board-to-schematic back-annotation step. */
      doc /* Reason: LibrePCB keeps schematics and boards automatically in sync within one project. */
    }
    requirement board {
      doc /* For each board, circuit_digest SHALL flag components that need placement but are not placed, board devices that reference no circuit component, board devices whose library device is absent from the component assembly options, and unconnected copper reported by DRC. */
      doc /* Reason: Physical layout can still be incomplete or inconsistent even though connectivity is shared. */
    }
    requirement desk {
      doc /* circuit_digest SHALL flag a deskConflict when the saved Copperleaf circuit differs from its last saved circuit digest and the LibrePCB read-back changes the same element, and SHALL send both values without overwriting the desk value. */
      doc /* Reason: A user may have edited the circuit on Copperleaf. */
    }
    requirement checks {
      doc /* circuit_digest SHALL run ERC and DRC in a LibrePCB invocation separate from required exports and SHALL store their findings; exit code 1 with readable ERC or DRC findings SHALL NOT discard successful digest exports. */
      doc /* Reason: LibrePCB returns exit code 1 for unapproved rule findings even when exports succeed. */
    }
    requirement unknown {
      doc /* When a board comparison or a check cannot run, circuit_digest SHALL record a checkUnavailable finding rather than reporting the circuit as consistent. */
      doc /* Reason: Missing evidence is not a clean result. */
    }
    :>> method = InkmiragianInterfaces::VerificationMethod::test;
    :>> verifiedBy = ("VER-60");
    :>> group = "circuit-digest";
  }

  requirement <'INK-R94'> CopperleafCircuitProposals : InkReq {
    subject digester : CircuitDigest;
    attribute requirementId : String = "INK-R94";
    doc /* circuit_digest SHALL send Copperleaf writes only as proposals through a separate proposal-only Copperleaf adapter, using the user own Copperleaf desk key from KeyStore, after checking the canonical graph hash and the current desk base revision; it SHALL refuse a stale base with staleDeskBase and preserve user-authored requirements and annotations outside the generated package. */
    doc /* Reason: Bridges local circuit digests into the Copperleaf working graph. */
    requirement human {
      doc /* inkmiragian SHALL never save, commit or merge a Copperleaf proposal; every Copperleaf Save SHALL remain human-gated (INK-R12, INK-R85). */
      doc /* Reason: A human authorizes every online desk Save. */
    }
    requirement renders {
      doc /* A Copperleaf proposal MAY include or reference the digest renders stored in the user MemNet only when the user selects includeRenders for that desk proposal; otherwise it SHALL carry render hashes only. */
      doc /* Reason: Private MemNet content is not exposed on an online desk without the user choosing it. */
    }
    :>> method = InkmiragianInterfaces::VerificationMethod::test;
    :>> verifiedBy = ("VER-61");
    :>> group = "circuit-digest";
  }

  requirement <'INK-R95'> HumanLibrePcbForwardEdits : InkReq {
    subject digester : CircuitDigest;
    attribute requirementId : String = "INK-R95";
    doc /* inkmiragian SHALL NOT write changes into a LibrePCB project; the user SHALL apply accepted Copperleaf changes, as well as placement and routing, in LibrePCB, and the next read-back SHALL show whether the saved LibrePCB project matches the desk. */
    doc /* Reason: LibrePCB 2.1.1 CLI provides no forward-update or preview-and-apply command, and its schematic and board already share one circuit. */
    :>> method = InkmiragianInterfaces::VerificationMethod::test;
    :>> verifiedBy = ("VER-61");
    :>> group = "circuit-digest";
  }

  requirement <'INK-R96'> CircuitHumanCheckedFabrication : InkReq {
    subject digester : CircuitDigest;
    attribute requirementId : String = "INK-R96";
    doc /* circuit_digest SHALL mark every result, graph document and Copperleaf proposal as not assessed for manufacturing readiness, SHALL never claim that a circuit is manufacturing-ready, and SHALL generate Gerber or Excellon fabrication data only on a separate explicit user request, into a new local directory, marked as requiring human review. */
    doc /* Reason: Passing ERC or DRC does not replace a human fabrication check. */
    requirement noFabricator {
      doc /* circuit_digest SHALL NOT upload fabrication data to any manufacturer or service. */
      doc /* Reason: Release for fabrication remains a human decision. */
    }
    :>> method = InkmiragianInterfaces::VerificationMethod::test;
    :>> verifiedBy = ("VER-61");
    :>> group = "circuit-digest";
  }

}
package InkmiragianCircuitVerification {
  private import ScalarValues::*;
  private import InkmiragianVerification::*;
  private import InkmiragianCircuitInterfaces::*;
  private import InkmiragianCircuitRequirements::*;

  verification def <'VER-55'> VerifyCircuitDigestTool {
    subject digester : CircuitDigest;
    objective {
      verify CircuitDigestTool;
    }
    doc /* Run circuit_digest and inkmiragian circuit digest on .lpp and .lppz fixtures: confirm identical results, dryRun true by default and no network calls. Run write mode: confirm project files and the project output directory are byte-identical and temporary outputs are removed. Run on Linux with xvfb and without a display or xvfb: confirm success and displayUnavailable. Run all existing schematic_digest tests unchanged. */
  }

  verification def <'VER-56'> VerifyLibrePcbVersionsAndInputs {
    subject digester : CircuitDigest;
    objective {
      verify PinnedLibrePcbRuntime;
      verify LibrePcbInputFormats;
    }
    doc /* Run LibrePCB 2.1.1 with file format 2: confirm acceptance. Run a missing CLI, an unlisted CLI version, an older format and a newer format, and direct KiCad and EasyEDA inputs: confirm the matching refusal and zero MemNet or desk writes. Confirm no KiCad process starts and only a tested release can change the allowlists. */
  }

  verification def <'VER-57'> VerifyCircuitGraphAndRenders {
    subject digester : CircuitDigest;
    objective {
      verify CircuitGraphPayload;
      verify CircuitRenders;
    }
    doc /* Digest a multi-board, multi-variant project with no saved output jobs: confirm every part, signal connection, board placement and variant BOM entry matches the project, traversals work, and renders and requested STEP are retrievable from MemNet. Make STEP fail: confirm the graph remains and missingArtifact is recorded. */
  }

  verification def <'VER-58'> VerifyCircuitMemNetAndSafety {
    subject digester : CircuitDigest;
    objective {
      verify CircuitMemNetWrite;
    }
    doc /* Write to loopback and authenticated tailnet MemNet; confirm unauthenticated and public remote endpoints refuse. Repeat unchanged input: confirm no-op. Change a nested file during export: confirm sourceChanged. Try another reader docKey and exceed the row cap: confirm refusal without writes. Confirm pruning affects only this document and no credential or absolute path appears. */
  }

  verification def <'VER-59'> VerifyCircuitReadBack {
    subject digester : CircuitDigest;
    objective {
      verify CircuitReadBack;
    }
    doc /* Save a LibrePCB edit to a part value, a connection and a BOM assembly choice, then run readBack: confirm one Copperleaf proposal containing each difference from the last saved desk digest. Repeat while pending: confirm no duplicate. Save the proposal as a human and rerun: confirm no proposal. Change another element while a different proposal is pending: confirm pendingProposalConflict. */
  }

  verification def <'VER-60'> VerifyCircuitMismatches {
    subject digester : CircuitDigest;
    objective {
      verify CircuitMismatches;
    }
    doc /* Digest a project with an unplaced component, an inconsistent board device and unrouted copper, and with a conflicting Copperleaf edit: confirm every finding appears in MemNet and in the Copperleaf proposal. Make DRC report errors with exit code 1: confirm exports and findings are retained. Make a check fail to run: confirm checkUnavailable. Resolve the findings and save the next read-back: confirm only then are they cleared. */
  }

  verification def <'VER-61'> VerifyCopperleafCircuitAndFabricationGates {
    subject digester : CircuitDigest;
    objective {
      verify CopperleafCircuitProposals;
      verify HumanLibrePcbForwardEdits;
      verify CircuitHumanCheckedFabrication;
    }
    doc /* Stage to a mock Copperleaf desk on current and stale revisions: confirm a proposal under the user own desk key, conflict refusal, and no Save. Confirm renders reach the desk only with includeRenders. Confirm no LibrePCB project write occurs. Request a normal digest and a fabrication export: confirm the normal digest creates no fabrication files, the explicit export is local and marked for human review, and every result says notAssessed. */
  }

  part circuitVerificationPlan {
    part ver55 : VerificationCase { :>> id = "VER-55"; :>> exam = false; :>> covers = ("INK-R86");
      :>> steps = "Run circuit_digest and inkmiragian circuit digest on .lpp and .lppz fixtures: confirm identical results, dryRun true by default and no network calls. Run write mode: confirm project files and the project output directory are byte-identical and temporary outputs are removed. Run on Linux with xvfb and without a display or xvfb: confirm success and displayUnavailable. Run all existing schematic_digest tests unchanged."; }
    part ver56 : VerificationCase { :>> id = "VER-56"; :>> exam = false; :>> covers = ("INK-R87", "INK-R88");
      :>> steps = "Run LibrePCB 2.1.1 with file format 2: confirm acceptance. Run a missing CLI, an unlisted CLI version, an older format and a newer format, and direct KiCad and EasyEDA inputs: confirm the matching refusal and zero MemNet or desk writes. Confirm no KiCad process starts and only a tested release can change the allowlists."; }
    part ver57 : VerificationCase { :>> id = "VER-57"; :>> exam = false; :>> covers = ("INK-R89", "INK-R90");
      :>> steps = "Digest a multi-board, multi-variant project with no saved output jobs: confirm every part, signal connection, board placement and variant BOM entry matches the project, traversals work, and renders and requested STEP are retrievable from MemNet. Make STEP fail: confirm the graph remains and missingArtifact is recorded."; }
    part ver58 : VerificationCase { :>> id = "VER-58"; :>> exam = false; :>> covers = ("INK-R91");
      :>> steps = "Write to loopback and authenticated tailnet MemNet; confirm unauthenticated and public remote endpoints refuse. Repeat unchanged input: confirm no-op. Change a nested file during export: confirm sourceChanged. Try another reader docKey and exceed the row cap: confirm refusal without writes. Confirm pruning affects only this document and no credential or absolute path appears."; }
    part ver59 : VerificationCase { :>> id = "VER-59"; :>> exam = false; :>> covers = ("INK-R92");
      :>> steps = "Save a LibrePCB edit to a part value, a connection and a BOM assembly choice, then run readBack: confirm one Copperleaf proposal containing each difference from the last saved desk digest. Repeat while pending: confirm no duplicate. Save the proposal as a human and rerun: confirm no proposal. Change another element while a different proposal is pending: confirm pendingProposalConflict."; }
    part ver60 : VerificationCase { :>> id = "VER-60"; :>> exam = false; :>> covers = ("INK-R93");
      :>> steps = "Digest a project with an unplaced component, an inconsistent board device and unrouted copper, and with a conflicting Copperleaf edit: confirm every finding appears in MemNet and in the Copperleaf proposal. Make DRC report errors with exit code 1: confirm exports and findings are retained. Make a check fail to run: confirm checkUnavailable. Resolve the findings and save the next read-back: confirm only then are they cleared."; }
    part ver61 : VerificationCase { :>> id = "VER-61"; :>> exam = false; :>> covers = ("INK-R94", "INK-R95", "INK-R96");
      :>> steps = "Stage to a mock Copperleaf desk on current and stale revisions: confirm a proposal under the user own desk key, conflict refusal, and no Save. Confirm renders reach the desk only with includeRenders. Confirm no LibrePCB project write occurs. Request a normal digest and a fabrication export: confirm the normal digest creates no fabrication files, the explicit export is local and marked for human review, and every result says notAssessed."; }
  }
}
package InkmiragianCircuitBehaviour {
  private import ScalarValues::*;
  action def CircuitDigestFlow {
    doc /* Invoked on request after the user saves; refusal stops before any remote write (INK-R86 to INK-R96). */
    action hashSavedProject;
    action checkTestedLibrePcb;
    action exportWithLibrePcb;
    action buildCircuitGraph;
    action checkSourceUnchanged;
    action writeUserMemNet;
    action diffAndStageCopperleaf;
    first hashSavedProject then checkTestedLibrePcb;
    first checkTestedLibrePcb then exportWithLibrePcb;
    first exportWithLibrePcb then buildCircuitGraph;
    first buildCircuitGraph then checkSourceUnchanged;
    first checkSourceUnchanged then writeUserMemNet;
    first writeUserMemNet then diffAndStageCopperleaf;
  }
}

package InkmiragianCircuitDeploy {
  private import ScalarValues::*;
  private import InkmiragianDeploy::*;
  private import InkmiragianCircuitInterfaces::*;

  part def LibrePcbLocalRuntime :> Node {
    doc /* Tested LibrePCB CLI as a separate process on any user PC beside inkmiragian; project files stay on that PC (INK-R86, INK-R87). */
    attribute testedCliVersions : String[1..*] = testedLibrePcbVersions.cliVersions;
  }
  part def ToLibrePcbLocal :> Link {
    doc /* Local process arguments and temporary output files (INK-R86). */
  }
}

package InkmiragianCircuitSystem {
  private import ScalarValues::*;
  private import InkmiragianSystem::*;
  private import InkmiragianCircuitInterfaces::*;
  private import InkmiragianCircuitBehaviour::*;

  part def CircuitDigester :> Component {
    doc /* Local circuit digester; replaces a hosted KiCad renderer (INK-R86 to INK-R96). */
    port librepcb : LibrePcbHeadlessPort;
    port memnet : CircuitMemNetPort;
    perform action digestFlow : CircuitDigestFlow;
  }
  part def CopperleafCircuitAdapter :> Component {
    doc /* Separate proposal-only adapter for circuit digests; the generic CopperleafAdapter stub remains (INK-R24, INK-R94). */
    port stagePort : CopperleafCircuitStagePort;
  }
  part inkmiragianCircuitSlice {
    part circuitDigester : CircuitDigester {
      :>> satisfies = ("INK-R86", "INK-R87", "INK-R88", "INK-R89", "INK-R90", "INK-R91", "INK-R92", "INK-R93", "INK-R94", "INK-R95", "INK-R96");
    }
    part copperleafCircuitAdapter : CopperleafCircuitAdapter {
      :>> satisfies = ("INK-R92", "INK-R94");
    }
  }
}
