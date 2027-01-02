/*
  inkmiragian -- circuit_digest through local PCBCraft headless CLI/MCP.
  Model-first slice following the mechanism_digest pattern.
*/

package InkmiragianCircuitInterfaces {
  private import ScalarValues::*;
  private import InkmiragianInterfaces::*;

  enum def CircuitOperation { enum digest; enum readBack; enum previewForwardUpdate; enum applyForwardUpdate; }
  enum def CircuitRefusalCode {
    enum pcbcraftNotFound;
    enum unpinnedPcbcraft;
    enum unknownFormatVersion;
    enum unsupportedFormat;
    enum pcbcraftFailed;
    enum forwardUpdateNotSaved;
    enum sourceChanged;
    enum docKeyConflict;
    enum pendingProposalConflict;
    enum schemaMissing;
    enum graphExceedsCap;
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
    enum deskConflict; enum outOfSync; enum boardOnlyEdit; enum ercFinding; enum drcFinding; enum missingArtifact; enum checkUnavailable;
  }
  enum def ManufacturingAssessment { enum notAssessed; }

  attribute def PcbCraftTestedVersions {
    doc /* Explicit compatibility allowlists for PCBCraft 0.4.0 shipped with inkmiragian; changed only by a tested inkmiragian release (INK-R87). */
    attribute cliVersions : String[1..*] = ("0.4.0");
    attribute fileFormatVersions : String[1..*] = ("pcbcraft-project/68", "pcbcraft-project/69", "pcbcraft-project/70", "pcbcraft-project/71", "pcbcraft-project/72", "pcbcraft-project/73", "pcbcraft-project/74", "pcbcraft-project/75", "pcbcraft-project/76", "pcbcraft-project/78", "pcbcraft-project/79", "pcbcraft-project/80", "pcbcraft-project/81", "pcbcraft-project/82", "pcbcraft-project/83", "pcbcraft-project/84", "pcbcraft-project/85", "pcbcraft-project/86", "pcbcraft-project/87");
    attribute schematicNetlistFormats : String[1..*] = ("pcbcraft-netlist/1");
    attribute boardNetlistFormats : String[1..*] = ("pcbcraft-netlist/2");
  }
  attribute testedPcbCraftVersions : PcbCraftTestedVersions;
  enum def CircuitProposalKind { enum readBack; enum forwardUpdate; }

  attribute def CircuitDigestInput {
    doc /* Input of circuit_digest and inkmiragian circuit digest. No credential field (INK-R86). */
    attribute filePath : String;
    attribute docKey : String;
    attribute operation : CircuitOperation = CircuitOperation::digest;
    attribute session : String[0..1];
    attribute dryRun : Boolean = true;
    attribute prune : Boolean = false;
    attribute includeStep : Boolean = false;
    attribute stageToCopperleaf : Boolean = false;
    attribute copperleafProject : String[0..1];
    attribute includeRenders : Boolean = false;
    attribute forwardProposalId : String[0..1];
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
    doc /* Proposal only; a human saves it on Copperleaf (INK-R92, INK-R94, INK-R95). */
    attribute proposalKind : CircuitProposalKind = CircuitProposalKind::readBack;
    attribute projectId : String;
    attribute baseRev : String;
    attribute docKey : String;
    attribute sourceSha256 : String;
    attribute canonicalGraphHash : String;
    attribute pcbcraftVersion : String;
    attribute fileFormatVersion : String;
    attribute circuitSnapshot : String;
    attribute boardSnapshot : String;
    attribute bomSnapshot : String;
    attribute forwardUpdate : CircuitForwardUpdate[0..1];
    attribute changes : CircuitDiffEntry[0..*];
    attribute findings : CircuitFinding[0..*];
    attribute renderSha256 : String[0..*];
    attribute includedRenders : String[0..*];
    attribute manufacturingAssessment : ManufacturingAssessment = ManufacturingAssessment::notAssessed;
    attribute humanSaveRequired : Boolean = true;
  }
  attribute def CircuitForwardUpdate {
    doc /* Public review content of a PCBCraft Update PCB preview; the runtime plan token stays in the local inkmiragian process (INK-R95). */
    attribute boardId : String;
    attribute previewChanges : String;
    attribute deferredChanges : String[0..*];
  }
  attribute def CircuitDigestResult {
    attribute dryRun : Boolean;
    attribute sourceSha256 : String;
    attribute canonicalGraphHash : String;
    attribute pcbcraftVersion : String;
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

  item def PcbCraftCommand { attribute arguments : String[1..*]; attribute mcpCommand : String[0..1]; attribute parameters : String[0..1]; }
  item def PcbCraftOutput { attribute exitCode : Integer; attribute outputFiles : String[0..*]; attribute messages : String[0..*]; }
  item def CircuitGraphBatch { attribute docKey : String; attribute canonicalGraphHash : String; attribute payload : String; }
  item def CircuitGraphAck { attribute written : Integer; }
  item def CopperleafCircuitStage { attribute proposal : CopperleafCircuitProposal; }
  item def CopperleafCircuitReply { attribute proposalId : String[0..1]; attribute currentRev : String; attribute savedSnapshot : String[0..1]; attribute humanSaved : Boolean = false; }

  port def PcbCraftHeadlessPort {
    doc /* Local headless CLI/MCP invocation of a tested pcbcraft-cli (INK-R86, INK-R87). */
    attribute testedCliVersions : String[1..*] = testedPcbCraftVersions.cliVersions;
    attribute testedFileFormatVersions : String[1..*] = testedPcbCraftVersions.fileFormatVersions;
    out item command : PcbCraftCommand;
    in item result : PcbCraftOutput;
  }
  port def CircuitMemNetPort {
    doc /* Graph exchange with the user's MemNet only through the Copperleaf desk adapter and the Copperleaf public face (INK-R83, INK-R91). */
    out item graphBatch : CircuitGraphBatch;
    in item graphAck : CircuitGraphAck;
  }
  port def CopperleafCircuitStagePort {
    doc /* Read the saved baseline and the human Save state of circuit proposals, and stage proposals; no Save operation (INK-R94, INK-R95). */
    out item stageRequest : CopperleafCircuitStage;
    in item stageReply : CopperleafCircuitReply;
  }
  action def CircuitDigest {
    doc /* Local PCBCraft digest into the user MemNet and optional Copperleaf read-back proposal (INK-R86 to INK-R96). */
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
    doc /* inkmiragian SHALL use PCBCraft (https://github.com/tangency-labs/pcbcraft) as its only supported local circuit editor and SHALL expose circuit_digest as an MCP tool and inkmiragian circuit digest <file> as the CLI command with the same result, for a native PCBCraft project folder, its project.json or a packed .pc archive. */
    doc /* Reason: PCBCraft replaces the hosted KiCad render route; it runs on any user PC beside inkmiragian. */
    requirement defaults {
      doc /* circuit_digest SHALL default dryRun to true, prune to false and operation to digest; operation readBack SHALL stage the read-back difference on Copperleaf. */
      doc /* Reason: Keeps previews harmless. */
    }
    requirement dryRun {
      doc /* With dryRun true, circuit_digest SHALL read local project files and run only local read-only PCBCraft exports or previews, return the planned result, delete its temporary files, apply no project change, and make no MemNet or desk connection. */
      doc /* Reason: Lets the user inspect a digest before anything leaves the PC. */
    }
    requirement existingReaders {
      doc /* The reader behaviour of schematic_digest, including the Eagle / Fusion reader, SHALL remain unchanged by the PCBCraft bridge and remain separate from it, including in the Rust schematic reader (INK-R48 to INK-R58, INK-R142). */
      doc /* Reason: Existing readers remain separate from the PCBCraft bridge. */
    }
    requirement process {
      doc /* circuit_digest SHALL run PCBCraft headless on the user's local PC as pcbcraft-cli mcp --project <file>. For digest and readBack, circuit_digest SHALL start pcbcraft-cli mcp --read-only --project <file or folder> as a separate headless process with an argument list and no shell, SHALL use the MCP execute tool for engine commands, SHALL write any export files only to a temporary directory outside the project, and SHALL end the process and remove that directory afterwards. */
      doc /* Reason: Reading a project must not change it or require a display. */
    }
    requirement scope {
      doc /* circuit_digest SHALL support a PCBCraft project with zero or one board and SHALL refuse with unsupportedFormat when the project has more than one board. */
      doc /* Reason: PCBCraft 0.4.0 Update PCB covers one schematic and one board. */
    }
    :>> method = InkmiragianInterfaces::VerificationMethod::test;
    :>> verifiedBy = ("VER-55");
    :>> group = "circuit-digest";
  }

  requirement <'INK-R87'> PinnedPcbCraftRuntime : InkReq {
    subject digester : CircuitDigest;
    attribute requirementId : String = "INK-R87";
    doc /* circuit_digest SHALL refuse before any MemNet, desk or project write, pcbcraftNotFound, unpinnedPcbcraft or unknownFormatVersion, when pcbcraft-cli is missing, when its --version output does not exactly match pcbcraft-cli followed by a tested CLI version, when the format field of project.json in the folder or .pc archive is not exactly one of the tested project formats, or when an exported netlist does not have the tested format and basis for its kind. */
    doc /* Reason: PCBCraft 0.4.0 is the pinned release; it writes pcbcraft-project/68 through /76 and /78 through /87 according to the features a project uses, so one format would reject ordinary projects. */
    requirement updates {
      doc /* Only a tested release of inkmiragian SHALL change the tested PCBCraft CLI, project format and netlist format allowlists. */
      doc /* Reason: Prevents callers or upstream releases from enabling untested versions. */
    }
    requirement missingInstall {
      doc /* The pcbcraftNotFound refusal SHALL tell the user to install a tested PCBCraft version on the PC running inkmiragian. */
      doc /* Reason: Users without PCBCraft need a clear next step. */
    }
    requirement olderFormat {
      doc /* When the project format is an older one that PCBCraft can still read, the unknownFormatVersion refusal SHALL tell the user to save the project with the tested PCBCraft version and run circuit_digest again. */
      doc /* Reason: circuit_digest does not migrate user projects itself. */
    }
    :>> method = InkmiragianInterfaces::VerificationMethod::test;
    :>> verifiedBy = ("VER-56");
    :>> group = "circuit-digest";
  }

  requirement <'INK-R88'> PcbCraftInputFormats : InkReq {
    subject digester : CircuitDigest;
    attribute requirementId : String = "INK-R88";
    doc /* circuit_digest SHALL return unsupportedFormat for a direct KiCad (.kicad_pro, .kicad_sch, .kicad_pcb), EasyEDA Pro (.epru, .epro2) or any other non-native PCBCraft project input, with no MemNet, desk or project write. */
    doc /* Reason: Only PCBCraft is a supported editor for circuit_digest; the existing schematic_digest readers keep their own inputs. */
    requirement imported {
      doc /* circuit_digest SHALL read as an ordinary native PCBCraft project a project that the user previously created in a separate destination with pcbcraft-cli import-kicad or import-easyeda. */
      doc /* Reason: Conversion stays a separate user action; PCBCraft may refuse an import or report omitted or changed items. */
    }
    requirement noFallback {
      doc /* circuit_digest SHALL NOT invoke KiCad, any hosted KiCad renderer or another circuit editor as a fallback. */
      doc /* Reason: The local PCBCraft bridge is the only circuit_digest route. */
    }
    :>> method = InkmiragianInterfaces::VerificationMethod::test;
    :>> verifiedBy = ("VER-56");
    :>> group = "circuit-digest";
  }

  requirement <'INK-R89'> CircuitGraphPayload : InkReq {
    subject digester : CircuitDigest;
    attribute requirementId : String = "INK-R89";
    doc /* circuit_digest SHALL build the circuit graph in one PCBCraft session from project.export_netlist (pcbcraft-netlist/1, basis schematic), pcb.export_netlist (pcbcraft-netlist/2, basis accepted) and project.bom for the base and each assembly variant, emitting sheets, parts, symbols, pins, nets and pin-to-net edges under the existing SchematicNodeKind and SchematicEdgeKind names (INK-R50), plus the board, its packages, terminal-to-pad mappings and placements, BOM entries and the edges between them. */
    doc /* Reason: These documented read-only exports describe the saved schematic, the accepted board and the BOM. */
    requirement identity {
      doc /* circuit_digest SHALL prefix every node key with docKey and identify projects and boards by their PCBCraft UUIDs, parts by the PCBCraft component ID, pins by component ID and terminal, and nets by their persistent net UUID or, when that UUID is null, by the sorted terminal set. */
      doc /* Reason: Designators and net names can change, and some nets have no persistent UUID. */
    }
    requirement parse {
      doc /* circuit_digest SHALL treat native project files and exports as data, reject archive or project paths that leave the project directory or pass through symbolic links outside it, and refuse with pcbcraftFailed when PCBCraft cannot open the project or a required schematic or BOM export fails. */
      doc /* Reason: Projects can come from other people. */
    }
    requirement consistency {
      doc /* circuit_digest SHALL refuse with sourceChanged before any MemNet, desk or project write when the schematic netlist, board netlist and BOM exports of one digest report different PCBCraft revisions. */
      doc /* Reason: The exports must describe one saved state. */
    }
    requirement noBoard {
      doc /* When the project has no board, circuit_digest SHALL keep the schematic graph and BOM and record no board; when a board exists but pcb.export_netlist fails, circuit_digest SHALL keep the schematic graph and BOM, retain the previously saved board data and record a checkUnavailable finding. */
      doc /* Reason: A populated board without an accepted baseline cannot export its netlist, and circuit_digest does not initialize that baseline by itself. */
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
    doc /* When renders are requested, circuit_digest SHALL export schematic renders through schematic.render_sheet or schematic.export_pdf, board renders through pcb.render_layout, and, when requested, a 3D PNG through pcbcraft-cli snapshot or STEP through pcbcraft-cli export-step, and SHALL store each artifact in the user MemNet linked to its circuit document or sheet. */
    doc /* Reason: Agents and Copperleaf then receive renders without calling a hosted renderer or opening local CAD files; PCBCraft read-only MCP sessions refuse pcb.export_step. */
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
    doc /* circuit_digest SHALL write circuit and PCB graphs to the user MemNet only through the Copperleaf desk adapter and the Copperleaf public face, using the own-graph check of INK-R83, SHALL check that the Copperleaf adapter is available before any write and refuse with copperleafFaceUnavailable, writing nothing, while it is unavailable, in the Rust build SHALL have Copperleaf write the digest straight into its working graph, not as a proposal and without a Save (INK-R148), SHALL refuse with graphExceedsCap before writing when the graph exceeds the target session row cap, and SHALL refuse with schemaMissing when the target session lacks a required node label. */
    doc /* Reason: Any user can run the bridge locally while agents query that user graph through Copperleaf. The shared MemNet gateway exists only inside the operator's private network and is never public, so a user's PC cannot reach it. Only the desks use that gateway; systemiragian uses the desks' public faces. Derived from inkmirage-platform@426cfa56 SM-R-6, a step of the platform root SM-R-1. The circuit graph kept here is part of the user's local graph that the next pass starts from; INK-R139 adds validated results and lessons. */
    requirement prune {
      doc /* circuit_digest SHALL touch only nodes of its own docKey; when that docKey belongs to another reader, another circuit editor or another PCBCraft project it SHALL refuse with docKeyConflict; it SHALL delete stale nodes only with prune true. */
      doc /* Reason: Protects graphs written by schematic_digest and other documents. */
    }
    requirement provenance {
      doc /* circuit_digest SHALL record the PCBCraft CLI version, the project format, both netlist formats, the SHA-256 of the saved .pc archive or of project.json and every registered project document and project-owned asset read, and a canonical graph hash; identical inputs and requested outputs SHALL be a no-op for each destination that already holds that digest. */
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
    doc /* systemiragian shall let the user read back their local hardware and software tool output during development, compare it with the requirements of their desk model, and return every finding, linked to the requirement it concerns, to that desk as a proposal or a flagged difference, without saving to the desk. */
    requirement detailedBehaviour {
      doc /* After the user saves in PCBCraft, when the user or an agent invokes circuit_digest with operation readBack, inkmiragian SHALL export the schematic JSON netlist with project.export_netlist (pcbcraft-netlist/1), the board netlist with pcb.export_netlist (pcbcraft-netlist/2) when a board exists and can be exported, and the BOM with project.bom, compare the schematic and board netlists with those of the last human-saved circuit digest of that docKey on the Copperleaf desk by netlist diff, using project.compare_netlist, and stage every added, removed and changed schematic, board, placement and BOM element as one Copperleaf proposal under the user own desk key. */
    }
    doc /* Reason: The saved desk digest is the baseline; the user or an agent starts read-back after saving, and inkmiragian detects manual edits itself without relying on PCBCraft back-annotation. Derived from inkmirage-platform@426cfa56 SM-R-5, a step of the platform root SM-R-1. Circuit netlist diff and recorded mismatches: INK-R92 and INK-R93. Desk status and desk differences: INK-R06 and INK-R07. Stamp verification: INK-R10 and INK-R19. Proposal-only changes to the desk record and human Save: INK-R12 and INK-R85. Digest writes into the desk working graph: INK-R148. */
    requirement baseline {
      doc /* The Copperleaf read-back proposal SHALL carry the normalized schematic, board and BOM snapshot, including the saved board placement, terminal-to-pad mapping and field data read from the native project, its source hash and canonical graph hash; that snapshot SHALL become the next baseline only when a human saves the proposal on Copperleaf; saving a forwardUpdate proposal SHALL NOT replace that baseline. */
      doc /* Reason: An unsaved or rejected proposal must not hide later edits; the exports alone do not retain every board-side detail. */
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
      doc /* When a different pending read-back proposal exists for the same docKey, circuit_digest SHALL leave it intact and report pendingProposalConflict with both proposal details to the caller, without staging a competing read-back proposal. */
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
    requirement boardOnly {
      doc /* circuit_digest SHALL flag as boardOnlyEdit every saved board-side difference from the schematic that PCBCraft cannot back-annotate, including pin or gate swaps, terminal-to-pad mapping changes, values, fields and package changes, with the affected elements and both values, for the user to decide, and SHALL never apply a board-only edit to the schematic or the board automatically; to find them it SHALL compare both netlists and the BOM and SHALL read the saved board baseline and board records as additional data, because pcb.export_netlist reports the live component reference and value. */
      doc /* Reason: PCBCraft 0.4.0 sends back only reference renames and renumbering; upstream feature request https://github.com/tangency-labs/pcbcraft/issues/2168 asks for headless sync reporting and broader back-annotation. */
    }
    requirement sync {
      doc /* circuit_digest SHALL flag as outOfSync, with its reasons, every out_of_sync state and every pending difference between the schematic and the board, including pending_update, pending_net and pending_removal findings, changes and blockers reported by the non-mutating pcb.preview_update, a board without an accepted baseline, and any out_of_sync reason from a fabrication check; a plain pad_net finding that only joins pads of one unwired terminal SHALL NOT by itself count as outOfSync. */
      doc /* Reason: The board keeps its own accepted baseline and can lag behind the schematic. */
    }
    requirement board {
      doc /* For the board, circuit_digest SHALL flag components that need placement but are not placed, board footprints that reference no schematic component, unplaced schematic units, and unconnected copper reported by DRC. */
      doc /* Reason: Physical layout can be incomplete even when the logical data agree. */
    }
    requirement desk {
      doc /* circuit_digest SHALL flag a deskConflict when the saved Copperleaf circuit differs from its last saved circuit digest and the PCBCraft read-back changes the same element, and SHALL send both values without overwriting the desk value. */
      doc /* Reason: A user may have edited the circuit on Copperleaf. */
    }
    requirement checks {
      doc /* circuit_digest SHALL run pcbcraft-cli check PROJECT --json - for ERC and DRC in an invocation separate from required exports and SHALL store its findings; exit code 3 with readable ERC or DRC findings SHALL NOT discard successful digest exports. */
      doc /* Reason: PCBCraft check exit code 3 means that findings were reported. */
    }
    requirement unknown {
      doc /* When a board comparison or a check cannot run, reports update_unavailable, or is truncated, circuit_digest SHALL record a checkUnavailable finding describing the missing evidence rather than reporting the circuit as consistent. */
      doc /* Reason: Missing evidence is not a clean result. */
    }
    :>> method = InkmiragianInterfaces::VerificationMethod::test;
    :>> verifiedBy = ("VER-60");
    :>> group = "circuit-digest";
  }

  requirement <'INK-R94'> CopperleafCircuitProposals : InkReq {
    subject digester : CircuitDigest;
    attribute requirementId : String = "INK-R94";
    doc /* circuit_digest SHALL send changes to the Copperleaf desk record only as proposals through the Copperleaf desk adapter in the Rust build (through the separate proposal-only Copperleaf adapter in the Node release), using the user own Copperleaf desk key from KeyStore, after checking the canonical graph hash and the current desk base revision; it SHALL refuse a stale base with staleDeskBase and preserve user-authored requirements and annotations outside the generated package. In the Rust build, while the Copperleaf adapter refuses with copperleafFaceUnavailable, circuit_digest SHALL refuse with copperleafFaceUnavailable, and nothing SHALL be written to Copperleaf or to MemNet (INK-R142). */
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

  requirement <'INK-R95'> DeskGatedPcbCraftUpdate : InkReq {
    subject digester : CircuitDigest;
    attribute requirementId : String = "INK-R95";
    doc /* On operation previewForwardUpdate, inkmiragian SHALL start one editable headless pcbcraft-cli mcp --project session, call pcb.preview_update with the board and the current expected_revision over MCP, and stage the complete returned changes, errors, warnings, blockers and deferred changes as a separate forwardUpdate proposal on Copperleaf, with existing board-only mismatches that the update could overwrite. */
    doc /* Reason: The user reviews the schematic-to-board update on the desk instead of in the PCBCraft Update PCB dialog. */
    requirement session {
      doc /* inkmiragian SHALL keep that PCBCraft session open until the preview is applied, cancelled or lost, SHALL keep plan_token only in local process memory, and SHALL close the session and discard the preview on request without changing the project. */
      doc /* Reason: PCBCraft plan tokens and revisions are valid only in the session that created them and are never saved. */
    }
    requirement apply {
      doc /* On operation applyForwardUpdate with dryRun false and forwardProposalId, inkmiragian SHALL read that proposal from Copperleaf and, only when Copperleaf shows that a human accepted exactly that forwardUpdate proposal by saving it, SHALL call pcb.apply_update once in the same session with the same board, the same plan_token and the preview expected_revision, followed by file.save; otherwise it SHALL refuse with forwardUpdateNotSaved. */
      doc /* Reason: Only a human Save on Copperleaf authorizes writing the update into the local project. */
    }
    requirement deferred {
      doc /* When the saved forwardUpdate proposal disclosed blocked changes or required consent for losses or remaps, inkmiragian SHALL pass only the deferred changes and consent disclosed in that proposal; any additional consent that PCBCraft requests SHALL make the preview stale. */
      doc /* Reason: Apply must not silently change a selection the human reviewed. */
    }
    requirement stale {
      doc /* When PCBCraft reports stale_revision or an invalid, cancelled or replaced plan_token, when the local project hash differs from the previewed one, when the Copperleaf proposal was superseded, or when the original session has ended, inkmiragian SHALL apply nothing from that preview, SHALL obtain a new pcb.preview_update and SHALL stage a new forwardUpdate proposal that needs a new human Save. */
      doc /* Reason: An old review must never apply changes the human did not see. */
    }
    requirement result {
      doc /* After applying, inkmiragian SHALL return board_update_result and run read-back, keeping remaining or unsaved changes visible; when file.save fails, inkmiragian SHALL report the failure and SHALL NOT overwrite the project on disk. */
      doc /* Reason: Applying an update changes the PCBCraft session before the project is saved. */
    }
    requirement human {
      doc /* inkmiragian SHALL write to a PCBCraft project on disk only through this desk-gated update, after a human Save, and that write SHALL refresh the working copy from saved Copperleaf state (INK-R165). A remote edit command, including placement or routing, MAY run in PCBCraft when the human or an agent asks, and its result SHALL return to Copperleaf only as a staged proposal, without saving the working copy. inkmiragian SHALL NOT initialize a board baseline. Placement and routing that the human does directly in PCBCraft remain the human's work, and SHALL reach Copperleaf as a read-back proposal. */
      doc /* Reason: PCBCraft Update PCB transfers schematic changes to the board; placement and routing remain human work. */
    }
    :>> method = InkmiragianInterfaces::VerificationMethod::test;
    :>> verifiedBy = ("VER-62");
    :>> group = "circuit-digest";
  }

  requirement <'INK-R96'> CircuitHumanCheckedFabrication : InkReq {
    subject digester : CircuitDigest;
    attribute requirementId : String = "INK-R96";
    doc /* circuit_digest SHALL mark every result, graph document and Copperleaf proposal as not assessed for manufacturing readiness, SHALL never claim that a circuit is manufacturing-ready, and SHALL generate Gerber or Excellon fabrication data only on a separate explicit user request, into a new local directory, marked as requiring human review. */
    doc /* Reason: Passing ERC or DRC does not replace a human fabrication check; inkmiragian generates requested Gerber or Excellon data with pcbcraft-cli export PROJECT RECIPE OUTPUT.zip. */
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
    doc /* Run circuit_digest and inkmiragian circuit digest on a PCBCraft folder, its project.json and a .pc archive on Linux without a display: confirm identical results, dryRun true by default and no network calls. Run write mode: confirm a read-only PCBCraft session, byte-identical project files and removed temporary outputs. Confirm nine inkmiragian tools. Run all existing schematic_digest tests unchanged. */
  }

  verification def <'VER-56'> VerifyPcbCraftVersionsAndInputs {
    subject digester : CircuitDigest;
    objective {
      verify PinnedPcbCraftRuntime;
      verify PcbCraftInputFormats;
    }
    doc /* Run PCBCraft 0.4.0 with each project format pcbcraft-project/68 through /76 and /78 through /87, including a packed .pc project: confirm acceptance. Run a missing CLI, an unlisted CLI version, project formats /63, /67, /77 and /88, an unlisted netlist format or mismatched netlist basis, a multi-board project, and direct KiCad and EasyEDA inputs: confirm the matching refusal and zero MemNet or desk writes. Read a native project previously imported from KiCad. Confirm no KiCad or other editor process starts and only a tested release can change the allowlists. */
  }

  verification def <'VER-57'> VerifyCircuitGraphAndRenders {
    subject digester : CircuitDigest;
    objective {
      verify CircuitGraphPayload;
      verify CircuitRenders;
    }
    doc /* Digest a multi-variant PCBCraft project with one board and nets with and without persistent UUIDs: confirm every part, terminal connection, board package, placement and variant BOM entry matches project.export_netlist, pcb.export_netlist and project.bom, traversals work, and renders and requested STEP are retrievable from MemNet. Make STEP fail: confirm the graph remains and missingArtifact is recorded. Digest a project without a board and a populated board without a baseline: confirm the schematic graph remains and the missing board export is flagged. */
  }

  verification def <'VER-58'> VerifyCircuitMemNetAndSafety {
    subject digester : CircuitDigest;
    objective {
      verify CircuitMemNetWrite;
    }
    doc /* Write circuit and PCB graphs through the Copperleaf adapter to a mock Copperleaf public HTTPS face; confirm the digest is written straight into Copperleaf's working graph, creates no proposal, needs no Save and leaves the desk record unchanged; confirm a rejected credential and a plain HTTP address refuse. Repeat unchanged input: confirm no-op. Change a nested file during export: confirm sourceChanged. Try another reader docKey and exceed the row cap: confirm refusal without writes. Confirm pruning affects only this document and no credential or absolute path appears. */
  }

  verification def <'VER-59'> VerifyCircuitReadBack {
    subject digester : CircuitDigest;
    objective {
      verify CircuitReadBack;
    }
    doc /* Save manual PCBCraft edits to a schematic part value, a connection, a board placement and a BOM assembly choice, without back-annotation, then run readBack: confirm one Copperleaf proposal containing each difference from the last saved desk digest. Repeat while pending: confirm no duplicate. Save the proposal as a human and rerun: confirm no proposal. Change another element while a different proposal is pending: confirm pendingProposalConflict. */
  }

  verification def <'VER-60'> VerifyCircuitMismatches {
    subject digester : CircuitDigest;
    objective {
      verify CircuitMismatches;
    }
    doc /* Digest projects with a board-side pin or gate swap, value, field and package difference, a pending schematic change, an unplaced component and a conflicting Copperleaf edit: confirm every boardOnlyEdit, outOfSync and other finding appears in MemNet and in the Copperleaf proposal. Return out_of_sync from a fabrication check: confirm it is flagged. Make the check exit 3 with findings: confirm exports and findings are retained. Make a check fail to run or return update_unavailable: confirm checkUnavailable. Resolve the findings and save the next read-back: confirm only then are they cleared. */
  }

  verification def <'VER-61'> VerifyCopperleafCircuitAndFabricationGates {
    subject digester : CircuitDigest;
    objective {
      verify CopperleafCircuitProposals;
      verify CircuitHumanCheckedFabrication;
    }
    doc /* Stage to a mock Copperleaf desk on current and stale revisions: confirm a proposal under the user own desk key, conflict refusal, and no Save. In the Rust build, with no Copperleaf public face but with another linked Copperleaf face available, run a non-dry circuit_digest requesting staging: confirm staging refuses with copperleafFaceUnavailable, no other face receives a proposal, and nothing is written to the desk or to MemNet. Run the same as a dry run: confirm nothing is written. Confirm renders reach the desk only with includeRenders. Confirm digest and readBack make no PCBCraft project write. Request a normal digest and a fabrication export: confirm the normal digest creates no fabrication files, the explicit local export uses pcbcraft-cli export and is marked for human review, and every result says notAssessed. */
  }

  part circuitVerificationPlan {
    part ver55 : VerificationCase { :>> id = "VER-55"; :>> exam = false; :>> covers = ("INK-R86");
      :>> steps = "Run circuit_digest and inkmiragian circuit digest on a PCBCraft folder, its project.json and a .pc archive on Linux without a display: confirm identical results, dryRun true by default and no network calls. Run write mode: confirm a read-only PCBCraft session, byte-identical project files and removed temporary outputs. Confirm nine inkmiragian tools. Run all existing schematic_digest tests unchanged."; }
    part ver56 : VerificationCase { :>> id = "VER-56"; :>> exam = false; :>> covers = ("INK-R87", "INK-R88");
      :>> steps = "Run PCBCraft 0.4.0 with each project format pcbcraft-project/68 through /76 and /78 through /87, including a packed .pc project: confirm acceptance. Run a missing CLI, an unlisted CLI version, project formats /63, /67, /77 and /88, an unlisted netlist format or mismatched netlist basis, a multi-board project, and direct KiCad and EasyEDA inputs: confirm the matching refusal and zero MemNet or desk writes. Read a native project previously imported from KiCad. Confirm no KiCad or other editor process starts and only a tested release can change the allowlists."; }
    part ver57 : VerificationCase { :>> id = "VER-57"; :>> exam = false; :>> covers = ("INK-R89", "INK-R90");
      :>> steps = "Digest a multi-variant PCBCraft project with one board and nets with and without persistent UUIDs: confirm every part, terminal connection, board package, placement and variant BOM entry matches project.export_netlist, pcb.export_netlist and project.bom, traversals work, and renders and requested STEP are retrievable from MemNet. Make STEP fail: confirm the graph remains and missingArtifact is recorded. Digest a project without a board and a populated board without a baseline: confirm the schematic graph remains and the missing board export is flagged."; }
    part ver58 : VerificationCase { :>> id = "VER-58"; :>> exam = false; :>> covers = ("INK-R91");
      :>> steps = "Write circuit and PCB graphs through the Copperleaf adapter to a mock Copperleaf public HTTPS face; confirm the digest is written straight into Copperleaf's working graph, creates no proposal, needs no Save and leaves the desk record unchanged; confirm a rejected credential and a plain HTTP address refuse. Repeat unchanged input: confirm no-op. Change a nested file during export: confirm sourceChanged. Try another reader docKey and exceed the row cap: confirm refusal without writes. Confirm pruning affects only this document and no credential or absolute path appears."; }
    part ver59 : VerificationCase { :>> id = "VER-59"; :>> exam = false; :>> covers = ("INK-R92");
      :>> steps = "Save manual PCBCraft edits to a schematic part value, a connection, a board placement and a BOM assembly choice, without back-annotation, then run readBack: confirm one Copperleaf proposal containing each difference from the last saved desk digest. Repeat while pending: confirm no duplicate. Save the proposal as a human and rerun: confirm no proposal. Change another element while a different proposal is pending: confirm pendingProposalConflict."; }
    part ver60 : VerificationCase { :>> id = "VER-60"; :>> exam = false; :>> covers = ("INK-R93");
      :>> steps = "Digest projects with a board-side pin or gate swap, value, field and package difference, a pending schematic change, an unplaced component and a conflicting Copperleaf edit: confirm every boardOnlyEdit, outOfSync and other finding appears in MemNet and in the Copperleaf proposal. Return out_of_sync from a fabrication check: confirm it is flagged. Make the check exit 3 with findings: confirm exports and findings are retained. Make a check fail to run or return update_unavailable: confirm checkUnavailable. Resolve the findings and save the next read-back: confirm only then are they cleared."; }
    part ver61 : VerificationCase { :>> id = "VER-61"; :>> exam = false; :>> covers = ("INK-R94", "INK-R96");
      :>> steps = "Stage to a mock Copperleaf desk on current and stale revisions: confirm a proposal under the user own desk key, conflict refusal, and no Save. In the Rust build, with no Copperleaf public face but with another linked Copperleaf face available, run a non-dry circuit_digest requesting staging: confirm staging refuses with copperleafFaceUnavailable, no other face receives a proposal, and nothing is written to the desk or to MemNet. Run the same as a dry run: confirm nothing is written. Confirm renders reach the desk only with includeRenders. Confirm digest and readBack make no PCBCraft project write. Request a normal digest and a fabrication export: confirm the normal digest creates no fabrication files, the explicit local export uses pcbcraft-cli export and is marked for human review, and every result says notAssessed."; }
    part ver62 : VerificationCase { :>> id = "VER-62"; :>> exam = false; :>> covers = ("INK-R95");
      :>> steps = "Preview an Update PCB: confirm pcb.preview_update receives board and expected_revision, the Copperleaf proposal lists every change and mismatch, and the project is unchanged. Apply before a human Save, after rejection and with dryRun true: confirm no write. Save as a human: confirm pcb.apply_update uses the same plan_token and expected_revision once and file.save persists it. Make the revision stale, change the files on disk or end the session: confirm nothing is applied and a new preview is staged for another human Save. Make file.save fail: confirm no overwrite. Confirm no placement, routing or baseline initialization command is sent and plan_token never appears in tool inputs, results or desk proposals."; }
  }
  verification def <'VER-62'> VerifyDeskGatedPcbCraftUpdate {
    subject digester : CircuitDigest;
    objective {
      verify DeskGatedPcbCraftUpdate;
    }
    doc /* Preview an Update PCB: confirm pcb.preview_update receives board and expected_revision, the Copperleaf proposal lists every change and mismatch, and the project is unchanged. Apply before a human Save, after rejection and with dryRun true: confirm no write. Save as a human: confirm pcb.apply_update uses the same plan_token and expected_revision once and file.save persists it. Make the revision stale, change the files on disk or end the session: confirm nothing is applied and a new preview is staged for another human Save. Make file.save fail: confirm no overwrite. Confirm no placement, routing or baseline initialization command is sent and plan_token never appears in tool inputs, results or desk proposals. */
  }

}
package InkmiragianCircuitBehaviour {
  private import ScalarValues::*;
  action def CircuitDigestFlow {
    doc /* Invoked on request after the user saves; refusal stops before any remote write (INK-R86 to INK-R96). In the Rust build, diffAndStageCopperleaf stages only through the Copperleaf desk adapter. The flow checks Copperleaf availability and the own graph through the Copperleaf adapter before writeUserMemNet; copperleafFaceUnavailable returns that code and nothing is written to Copperleaf or to MemNet (INK-R91, INK-R94). */
    action hashSavedProject;
    action checkTestedPcbCraft;
    action exportWithPcbCraft;
    action buildCircuitGraph;
    action checkSourceUnchanged;
    action writeUserMemNet;
    action diffAndStageCopperleaf;
    first hashSavedProject then checkTestedPcbCraft;
    first checkTestedPcbCraft then exportWithPcbCraft;
    first exportWithPcbCraft then buildCircuitGraph;
    first buildCircuitGraph then checkSourceUnchanged;
    first checkSourceUnchanged then writeUserMemNet;
    first writeUserMemNet then diffAndStageCopperleaf;
  }
}

package InkmiragianCircuitDeploy {
  private import ScalarValues::*;
  private import InkmiragianDeploy::*;
  private import InkmiragianCircuitInterfaces::*;

  part def PcbCraftLocalRuntime :> Node {
    doc /* Tested PCBCraft CLI/MCP as a separate process on any user PC beside inkmiragian; project files stay on that PC (INK-R86, INK-R87). */
    attribute testedCliVersions : String[1..*] = testedPcbCraftVersions.cliVersions;
  }
  part def ToPcbCraftLocal :> Link {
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
    port pcbcraft : PcbCraftHeadlessPort;
    port memnet : CircuitMemNetPort;
    perform action digestFlow : CircuitDigestFlow;
  }
  part def CopperleafCircuitAdapter :> Component {
    doc /* Proposal-only adapter for circuit digests (INK-R94). In the Rust build it is part of the one Copperleaf desk adapter under the root part (INK-R146, INK-R155); the Node release keeps the generic CopperleafAdapter stub (INK-R24). */
    port stagePort : CopperleafCircuitStagePort;
  }
  part inkmiragianCircuitSlice {
    part circuitDigester : CircuitDigester {
      :>> satisfies = ("INK-R86", "INK-R87", "INK-R88", "INK-R89", "INK-R90", "INK-R91", "INK-R92", "INK-R93", "INK-R94", "INK-R95", "INK-R96");
    }
    part copperleafCircuitAdapter : CopperleafCircuitAdapter {
      :>> satisfies = ("INK-R92", "INK-R94", "INK-R95");
    }
  }
}
