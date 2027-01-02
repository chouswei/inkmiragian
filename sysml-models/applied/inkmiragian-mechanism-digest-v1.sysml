/*
  inkmiragian -- mechanism_digest, MemNet writes through the Solidleaf desk adapter, and Solidleaf proposal staging.
  Model-first slice extending the existing schematic_digest pattern.
*/

package InkmiragianMechanismInterfaces {
  private import ScalarValues::*;
  private import ISQ::*;
  private import InkmiragianInterfaces::*;

  enum def MechanismNodeKind {
    doc /* Node kinds of the CAD-independent MemNet mechanism graph written by mechanism_digest (INK-R81). */
    enum MechDoc;
    enum MechPart;
    enum MechOcc;
    enum MechBody;
    enum MechJoint;
    enum MechParam;
  }

  enum def MechanismEdgeKind {
    doc /* Edge kinds of the CAD-independent MemNet mechanism graph written by mechanism_digest (INK-R81). */
    enum hasPart;
    enum instanceOf;
    enum childOf;
    enum bodyOf;
    enum jointA;
    enum jointB;
    enum coupledTo;
    enum rigidWith;
    enum dependsOn;
    enum fixedToGround;
  }

  enum def MechanismJointKind {
    doc /* Kinematic joint kinds emitted by SolidCraft headless evaluation (INK-R81). */
    enum rigid;
    enum revolute;
    enum slider;
    enum cylindrical;
    enum pinSlot;
    enum planar;
    enum ball;
  }

  enum def MechanismRefusalCode {
    doc /* Compact machine codes returned by mechanism_digest, MemNet writes through the Solidleaf desk adapter, and Solidleaf staging (INK-R78 to INK-R85). */
    enum solidcraftNotFound;
    enum unpinnedSolidcraft;  /* CLI version is absent from the tested CLI allowlist (INK-R79). */
    enum unknownFormatVersion;
    enum solidcraftFailed;
    enum urdfNotPrimary;
    enum staleDeskBase;
    enum concurrentDeskConflict;
    enum saveForbidden;
  }

  attribute def SolidleafIntakeRefusal {
    doc /* Error reply from Solidleaf refusing a staging proposal (INK-R97, INK-R99). */
    attribute code : String;
    attribute 'message' : String[0..1] { doc /* Server's reason text for the refusal. */ }
    attribute conflictingElements : String[0..*];
  }

  attribute def DeskMemNetTarget {
    doc /* Target of mechanism_digest MemNet writes (INK-R83): the user's own graph on Solidleaf, reached only through the Solidleaf desk adapter and the Solidleaf public HTTPS face with the user's own Solidleaf credential; credentials never appear in tool inputs or results. */
    attribute desk : String = "solidleaf";
    attribute requiresBearerAuth : Boolean = true;
  }

  attribute def MechanismDigestInput {
    doc /* Input of mechanism_digest and inkmiragian mechanism digest (INK-R78, INK-R79, INK-R83). No credential field. */
    attribute filePath : String;
    attribute docKey : String;
    attribute sessionKey : String[0..1];
    attribute dryRun : Boolean = true;
    attribute prune : Boolean = false;
    attribute crossCheckUrdf : Boolean = false;
    attribute stageToSolidleaf : Boolean = false;
    attribute solidleafProject : String[0..1];
  }

  attribute def MechanismDigestResult {
    doc /* Result of mechanism_digest (INK-R78, INK-R80, INK-R81, INK-R84). Holds no session secret or token. */
    attribute dryRun : Boolean;
    attribute sourceSha256 : String;
    attribute canonicalGraphHash : String;
    attribute solidcraftVersion : String;
    attribute cadFormatVersion : String;
    attribute noop : Boolean;
    attribute nodeCounts : String[0..*];
    attribute edgeCounts : String[0..*];
    attribute totalDof : Integer;
    attribute totalMass : MassValue;
    attribute warnings : String[0..*];
    attribute urdfCrossCheckSummary : String[0..1];
    attribute created : Integer;
    attribute updated : Integer;
    attribute unchanged : Integer;
    attribute stale : Integer;
    attribute pruned : Integer;
    attribute stagedProposalId : String[0..1];
    attribute stagedBaseRev : String[0..1];
  }

  attribute def SolidleafDigestProposal {
    doc /* Proposal payload staged onto a Solidleaf desk; never auto-saved (INK-R84, INK-R85). */
    attribute projectId : String;
    attribute baseRev : String;
    attribute docKey : String;
    attribute sourceSha256 : String;
    attribute canonicalGraphHash : String;
    attribute solidcraftVersion : String;
    attribute cadFormatVersion : String;
    attribute digestSchemaVersion : String = "1";
    attribute humanSaveRequired : Boolean = true;
  }

  attribute def SolidCraftTestedVersions {
    doc /* Explicit compatibility allowlists shipped with inkmiragian; changed only by a tested inkmiragian release (INK-R79). */
    attribute cliVersions : String[1..*] = ("0.77.0");
    attribute scFormatVersions : String[1..*] = ("solidcraft/107");
  }

  attribute testedSolidCraftVersions : SolidCraftTestedVersions;

  port def SolidCraftHeadlessPort {
    doc /* Local stdio MCP bridge to a tested solidcraft-cli mcp --headless --in <file> (INK-R79). */
    attribute testedCliVersions : String[1..*] = testedSolidCraftVersions.cliVersions;
    attribute testedScFormatVersions : String[1..*] = testedSolidCraftVersions.scFormatVersions;
    out item mcpRequest : String;
    in item mcpReply : String;
  }

  port def DeskMemNetPort {
    doc /* Graph exchange with Solidleaf only through the Solidleaf desk adapter and the Solidleaf public HTTPS face (INK-R83). */
    out item graphWriteBatch : String;
    in item graphWriteAck : String;
  }

  port def SolidleafStagePort {
    doc /* Proposal-only staging interface to the online Solidleaf desk; exposes no Save operation (INK-R84, INK-R85). */
    out item stageRequest : SolidleafDigestProposal;
    in item stageReply : String;
  }

  action def MechanismDigest {
    doc /* Thin tool: drives mechanism-digest against tested SolidCraft headless CLI/MCP, writes to the user's MemNet only through the Solidleaf desk adapter and the Solidleaf public HTTPS face, and optionally stages a proposal on Solidleaf without saving (INK-R78 to INK-R85). */
    in input : MechanismDigestInput;
    out result : MechanismDigestResult;
  }

  attribute def MechanismDigestDependency {
    doc /* Mechanism digest implementation inside the systemiragian Rust binary, used by mechanism_digest (INK-R78, INK-R142). The Node release invokes the standalone mechanism-digest package. */
    attribute implementation : String = "systemiragian Rust binary";
    attribute testedCliVersions : String[1..*] = testedSolidCraftVersions.cliVersions;
    attribute testedScFormatVersions : String[1..*] = testedSolidCraftVersions.scFormatVersions;
  }
}

package InkmiragianMechanismRequirements {
  private import ScalarValues::*;
  private import InkmiragianInterfaces::*;
  private import InkmiragianRequirements::*;
  private import InkmiragianMechanismInterfaces::*;

  requirement <'INK-R78'> MechanismDigestTool : InkReq {
    subject digester : MechanismDigest;
    attribute requirementId : String = "INK-R78";
    doc /* inkmiragian SHALL expose mechanism_digest as an MCP tool and inkmiragian mechanism digest as a CLI command, defaulting dryRun to true and prune to false, prefixing every node with docKey, enforcing the target session row cap, storing no raw CAD geometry, and exposing no credentials in inputs or results. */
    doc /* Reason: extends the established schematic_digest pattern to mechanical assemblies for any user running local parametric CAD. */
    :>> method = InkmiragianInterfaces::VerificationMethod::test;
    :>> verifiedBy = ("VER-48");
    :>> group = "mechanism-digest";
  }

  requirement <'INK-R79'> PinnedSolidCraftRuntime : InkReq {
    subject digester : MechanismDigest;
    attribute requirementId : String = "INK-R79";
    doc /* mechanism_digest SHALL obtain solved assembly facts from a SolidCraft headless CLI MCP server over stdio and SHALL refuse, without writing, any CLI version that is not on the explicit tested CLI version allowlist (unpinnedSolidcraft) or any .sc format version that is not on the explicit tested .sc format version allowlist (unknownFormatVersion), matching each version exactly against testedSolidCraftVersions. */
    doc /* Reason: SolidCraft is pre-1.0 with frequent format changes, and solved joint axes, DoF and mass require SolidCraft rebuild rather than raw ZIP parsing. */
    requirement updateTestedVersions {
      doc /* inkmiragian SHALL change the tested CLI and .sc format version allowlists only through a tested release of inkmiragian. */
      doc /* Reason: keeps callers and newly published SolidCraft releases from enabling untested versions at runtime. */
    }
    :>> method = InkmiragianInterfaces::VerificationMethod::test;
    :>> verifiedBy = ("VER-49");
    :>> group = "mechanism-digest";
  }

  requirement <'INK-R80'> MechanismProvenanceHash : InkReq {
    subject digester : MechanismDigest;
    attribute requirementId : String = "INK-R80";
    doc /* mechanism_digest SHALL record the SHA-256 hash of the source CAD file and any linked files plus a canonical graph hash for provenance, treating unchanged hashes as a no-op and treating SolidCraft document revision ids as valid only within one process session. */
    doc /* Reason: SolidCraft document revision ids change across separate openings, so persistent sync and idempotency must key on content hashes. */
    :>> method = InkmiragianInterfaces::VerificationMethod::test;
    :>> verifiedBy = ("VER-50");
    :>> group = "mechanism-digest";
  }

  requirement <'INK-R81'> MechanismGraphPayload : InkReq {
    subject digester : MechanismDigest;
    attribute requirementId : String = "INK-R81";
    doc /* mechanism_digest SHALL emit parts and expanded occurrences, joints with kind, solved axis, origin, values and limits, solved degrees of freedom, evaluated body mass properties, user parameters, and query-derived BOM metadata into the CAD-independent mechanism graph. */
    doc /* Reason: provides agents with solved mechanical connectivity, kinematics, mass and BOM without needing the local CAD file. */
    :>> method = InkmiragianInterfaces::VerificationMethod::test;
    :>> verifiedBy = ("VER-48");
    :>> group = "mechanism-digest";
  }

  requirement <'INK-R82'> UrdfCrossCheckOnly : InkReq {
    subject digester : MechanismDigest;
    attribute requirementId : String = "INK-R82";
    doc /* mechanism_digest SHALL treat SolidCraft URDF export only as an optional cross-check and SHALL NOT use URDF as the primary source for joints or degrees of freedom. */
    doc /* Reason: SolidCraft URDF export drops closed-loop joints and cannot represent non-tree linkages completely. */
    :>> method = InkmiragianInterfaces::VerificationMethod::test;
    :>> verifiedBy = ("VER-51");
    :>> group = "mechanism-digest";
  }

  requirement <'INK-R83'> DeskMemNetWrite : InkReq {
    subject endpoint : DeskMemNetTarget;
    attribute requirementId : String = "INK-R83";
    doc /* mechanism_digest SHALL read and write the user's MemNet for mechanisms only through the Solidleaf desk adapter and the Solidleaf public face, over HTTPS with the user's own Solidleaf credential, and SHALL refuse any direct connection to a MemNet engine or to the MemNet gateway. In the Rust build, Solidleaf SHALL write a non-dry mechanism digest straight into its working graph; this write is not a proposal and needs no Save (INK-R148). */
    doc /* Reason: lets any user run inkmiragian beside CAD on their PC while agents query the user's MemNet graph through the desks without touching CAD files. The shared MemNet gateway exists only inside the operator's private network and is never public, so a user's PC cannot reach it. Only the desks use that gateway; systemiragian uses the desks' public faces. Derived from inkmirage-platform@95fcc9ec58315c44e7fe9a9bef8b89039c1e1d63 SM-R-22: every desk reaches MemNet through the one shared MemNet gateway, not a private or per-product engine connection. */
    requirement deskRouting {
      doc /* In the Rust build, every MemNet read or write of systemiragian SHALL go through the adapter of the owning desk, which connects only to that desk's public face with the user's own credential for that desk (INK-R147); Datumleaf remains read-only without a credential (INK-R40). Ownership: mechanism_digest (mechanisms) belongs to Solidleaf; circuit_digest (circuits and PCB) and schematic_digest (schematics) belong to Copperleaf; lesson storage belongs to SysMLEdge; graph_view reads belong to the desk whose graph is viewed, defaulting to SysMLEdge when no desk is named. While the owning desk's face is unavailable, the MemNet read or write SHALL refuse with that desk's code, and nothing SHALL be written. The unavailable codes are sysmledgeFaceUnavailable for SysMLEdge, atelierExportUnavailable for Atelier, solidleafFaceUnavailable for Solidleaf, copperleafFaceUnavailable for Copperleaf, datumleafExportUnavailable for Datumleaf, endleafExportUnavailable for Endleaf and syngraphFaceUnavailable for Syngraph. systemiragian SHALL NOT fall back to another desk, to a MemNet gateway or to a MemNet engine. The former servePort input, the former --port flag, the former memnetEndpoint input and the former --endpoint flag SHALL NOT be accepted. */
    }
    requirement noOnlineMemNet {
      doc /* Before using any MemNet, for a read or a write, systemiragian SHALL confirm through the owning desk that the target is the user's own graph, by reading the graph id from that desk's public face and comparing it with the user's configured own-graph id. The user's own-graph id SHALL have no default. This applies to mechanism_digest, circuit_digest (INK-R91), schematic_digest, graph_view (INK-R108) and lesson storage and transfer (INK-R139, INK-R140). If the check fails, systemiragian SHALL refuse with a code and send no graph content, lesson or write, and SHALL open no session and change no graph. Holding a valid credential or reaching any network SHALL NOT by itself make a target the user's own graph. */
      requirement graphIdCheck {
        doc /* systemiragian SHALL read, through the owning desk's adapter, the id of the graph that the owning desk holds for the user, with a read-only request before any write and before any other read of that graph. That id SHALL match the user's configured own-graph id. A different, missing or unreadable target id, or an unset own-graph id, SHALL fail this check. */
      }
    }
    :>> group = "mechanism-digest";
  }

  requirement <'INK-R84'> SolidleafProposalStaging : InkReq {
    subject proposal : SolidleafDigestProposal;
    attribute requirementId : String = "INK-R84";
    doc /* inkmiragian SHALL stage mechanism digest outputs as proposals on the online Solidleaf desk, in the Rust build only through the Solidleaf desk adapter, after verifying the canonical graph hash and current desk base revision, reporting conflicts on concurrent desk edits and preserving user-authored requirements and annotations outside the generated package. In the Rust build, while the Solidleaf adapter refuses with solidleafFaceUnavailable, mechanism_digest SHALL refuse with solidleafFaceUnavailable and write nothing to Solidleaf or to MemNet. */
    doc /* Reason: bridges local CAD digests into a shared team working graph without clobbering human engineering decisions. */
    :>> method = InkmiragianInterfaces::VerificationMethod::test;
    :>> verifiedBy = ("VER-53");
    :>> group = "mechanism-digest";
  }

  requirement <'INK-R85'> HumanGatedSaveInvariant : InkReq {
    subject proposal : SolidleafDigestProposal;
    attribute requirementId : String = "INK-R85";
    doc /* inkmiragian SHALL NOT save, commit or merge any staged proposal on Solidleaf or any other online desk; every desk Save SHALL remain human-gated. */
    doc /* Reason: preserves the InkMirage invariant that agents and local connectors stage only and a human authorizes every Save. */
    :>> method = InkmiragianInterfaces::VerificationMethod::inspection;
    :>> verifiedBy = ("VER-54");
    :>> group = "mechanism-digest";
  }

  requirement <'INK-R97'> SolidleafUnmappedRefusalReason : InkReq {
    subject proposal : SolidleafDigestProposal;
    attribute requirementId : String = "INK-R97";
    doc /* When Solidleaf refuses a staging proposal with an error code that SolidleafAdapter does not map, mechanism_digest SHALL show both the server's error code and the server's reason text from the reply's message field in the user-facing result of the MCP tool and the CLI command. */
    doc /* Reason: A code alone does not tell the user why Solidleaf refused, for example which version combination is untested. */
    requirement protectRefusalDetails {
      doc /* inkmiragian SHALL remove credentials from the displayed refusal, as required by INK-R78. */
    }
    requirement missingRefusalReason {
      doc /* When the refusal reply carries no reason text, mechanism_digest SHALL show the error code. */
    }
    :>> method = InkmiragianInterfaces::VerificationMethod::test;
    :>> verifiedBy = ("VER-63");
    :>> group = "mechanism-digest";
  }

  requirement <'INK-R98'> SolidleafStagingBeforeMemNet : InkReq {
    subject digester : MechanismDigest;
    attribute requirementId : String = "INK-R98";
    doc /* When a non-dry run requests Solidleaf staging, mechanism_digest SHALL stage the proposal on Solidleaf before making any change to MemNet, including opening a new MemNet session. */
    doc /* Reason: The Solidleaf proposal is built from the CAD digest and does not depend on a MemNet write; staging first avoids leaving local changes that would need to be rolled back, including pruned nodes and edges. */
    requirement writeOnAcceptance {
      doc /* mechanism_digest SHALL write the MemNet graph through the Solidleaf desk adapter only after Solidleaf accepts the staging proposal, when Solidleaf staging is requested. While the Solidleaf adapter refuses with solidleafFaceUnavailable, the call SHALL refuse with solidleafFaceUnavailable and write nothing to Solidleaf or to MemNet (INK-R142). */
    }
    requirement noMemNetChangeOnRefusal {
      doc /* When Solidleaf refuses the staging proposal, with any error code including untestedVersion, or when staging fails without an acceptance, mechanism_digest SHALL leave MemNet and its recorded session unchanged, including solidleafFaceUnavailable in the Rust build. */
    }
    requirement localOnlyRun {
      doc /* When a non-dry run does not request Solidleaf staging, mechanism_digest SHALL stage no design proposal; in the Rust build it SHALL still check the own graph and write the MemNet graph only through the Solidleaf desk adapter, and SHALL write nothing while that adapter refuses with solidleafFaceUnavailable. The Node release writes it without contacting Solidleaf. */
    }
    requirement memNetFailureAfterStaging {
      doc /* When Solidleaf accepts the proposal and the subsequent MemNet write fails, mechanism_digest SHALL report the MemNet failure together with the id of the proposal that remains staged on Solidleaf. */
    }
    :>> method = InkmiragianInterfaces::VerificationMethod::test;
    :>> verifiedBy = ("VER-64");
    :>> group = "mechanism-digest";
  }

  requirement <'INK-R99'> SolidleafVersionCompatibility : InkReq {
    subject desk : InkmiragianMechanismDeploy::SolidleafDeskService;
    attribute requirementId : String = "INK-R99";
    doc /* Solidleaf SHALL refuse a staging proposal with untestedVersion when the combination of its solidcraftVersion, cadFormatVersion and effective digestSchemaVersion is untested. */
    doc /* Reason: Solidleaf accepts only combinations of SolidCraft, CAD format and digest schema that have been tested together. */
    requirement missingDigestSchemaDefault {
      doc /* When a received proposal omits digestSchemaVersion, Solidleaf SHALL treat digestSchemaVersion as "1". */
    }
    :>> method = InkmiragianInterfaces::VerificationMethod::test;
    :>> verifiedBy = ("VER-65");
    :>> group = "mechanism-digest";
  }

  requirement <'INK-R100'> ExplicitDigestSchemaVersion : InkReq {
    subject proposal : SolidleafDigestProposal;
    attribute requirementId : String = "INK-R100";
    doc /* mechanism_digest SHALL include digestSchemaVersion explicitly as the string "1" in every proposal it stages on Solidleaf. */
    doc /* Reason: Sending the schema version makes the compatibility check independent of the server's default for omitted values. */
    :>> method = InkmiragianInterfaces::VerificationMethod::test;
    :>> verifiedBy = ("VER-65");
    :>> group = "mechanism-digest";
  }
}

package InkmiragianMechanismBehaviour {
  private import ScalarValues::*;
  private import InkmiragianMechanismInterfaces::*;

  action def MechanismDigestFlow {
    doc /* Local CAD digest into MemNet only through the Solidleaf desk adapter and optional Solidleaf proposal staging (INK-R78 to INK-R85). */
    action hashSourceFiles;
    action checkPinnedSolidCraft;
    action queryHeadlessMcp;
    action optionalUrdfCrossCheck;
    action buildMechanismGraph;
    action stageSolidleafProposal {
      doc /* Optional: stages the proposal only on a non-dry run with stageToSolidleaf true. Only acceptance continues to writeMemNetGraph, which in the Rust build writes only through the Solidleaf desk adapter; in the Rust build this step stages only through the Solidleaf desk adapter. Skipped when staging is not requested (INK-R98). */
    }
    action writeMemNetGraph;
    first hashSourceFiles then checkPinnedSolidCraft;
    first checkPinnedSolidCraft then queryHeadlessMcp;
    first queryHeadlessMcp then optionalUrdfCrossCheck;
    first optionalUrdfCrossCheck then buildMechanismGraph;
    /* Dry runs end after local graph building. Staging is skipped when stageToSolidleaf is false.
       A refusal or failure of stageSolidleafProposal, including solidleafFaceUnavailable, ends the run before writeMemNetGraph (INK-R98). */
    first buildMechanismGraph then stageSolidleafProposal;
    first stageSolidleafProposal then writeMemNetGraph;
  }
}

package InkmiragianMechanismDeploy {
  private import ScalarValues::*;
  private import InkmiragianDeploy::*;
  private import InkmiragianMechanismInterfaces::*;

  part def SolidCraftLocalRuntime :> Node {
    doc /* Headless SolidCraft CLI at a tested version running on the user's PC beside inkmiragian (INK-R79). CAD files stay on the user's machine. */
    attribute testedCliVersions : String[1..*] = testedSolidCraftVersions.cliVersions;
  }

  part def DeskMemNetService :> Node {
    doc /* User's MemNet graph held by the owning desk; systemiragian reaches it only through that desk's adapter, and agents query it through the desk without CAD files (INK-R83). */
    attribute requiresAuthOffLoopback : Boolean = true;
  }

  part def SolidleafDeskService :> Node {
    doc /* Online Solidleaf mechanism working-graph desk at solidleaf.inkmirage.xyz; accepts from inkmiragian only staged proposals for changes to its desk record and, in the Rust build, mechanism digest writes into its working graph (INK-R84, INK-R85, INK-R99, INK-R148). */
    attribute hostName : String = "solidleaf.inkmirage.xyz";
    attribute defaultDigestSchemaVersion : String = "1" { doc /* Used by Solidleaf only when a received proposal omits digestSchemaVersion (INK-R99). */ }
  }

  part def ToSolidCraftLocal :> Link {
    doc /* Local stdio MCP to tested solidcraft-cli --headless (INK-R79). */
  }

  part def ToDeskMemNet :> Link {
    doc /* HTTPS graph write to the owning desk's public face through the owning desk adapter, with the user's own credential for that desk (INK-R83). */
  }

  part def ToSolidleafStage :> Link {
    doc /* HTTPS proposal staging only; no Save operation exposed (INK-R84, INK-R85). */
  }
}

package InkmiragianMechanismVerification {
  private import ScalarValues::*;
  private import InkmiragianVerification::*;
  private import InkmiragianMechanismInterfaces::*;
  private import InkmiragianMechanismRequirements::*;

  verification def <'VER-48'> VerifyMechanismDigestDryRunAndPayload {
    subject digester : MechanismDigest;
    objective {
      verify MechanismDigestTool;
      verify MechanismGraphPayload;
    }
    doc /* Run mechanism_digest with dryRun true on a sample hinge .sc fixture: confirm zero MemNet or network calls, sourceSha256 and canonicalGraphHash populated, solved joint axis (-X), DoF, mass properties, parameters and BOM counts returned, and no credentials or raw geometry in output. */
  }

  verification def <'VER-49'> VerifyPinnedSolidCraftRefusal {
    subject digester : MechanismDigest;
    objective {
      verify PinnedSolidCraftRuntime;
    }
    doc /* Run mechanism_digest with SolidCraft CLI 0.77.0 and .sc format solidcraft/107, then use a test release whose allowlists contain several versions and run each listed CLI and format version: confirm every listed version is accepted. Separately run with a CLI version absent from the list and with a .sc format version absent from the list: confirm refusal with unpinnedSolidcraft / unknownFormatVersion respectively and zero MemNet or Solidleaf writes. Inspect the release and tool inputs: confirm only a tested inkmiragian release changes either allowlist. */
  }

  verification def <'VER-50'> VerifyMechanismProvenanceNoop {
    subject digester : MechanismDigest;
    objective {
      verify MechanismProvenanceHash;
    }
    doc /* Run mechanism_digest twice on the same .sc fixture across separate SolidCraft openings (where document.revision differs): confirm second run reports noop true and writes zero rows. */
  }

  verification def <'VER-51'> VerifyUrdfCrossCheckBoundary {
    subject digester : MechanismDigest;
    objective {
      verify UrdfCrossCheckOnly;
    }
    doc /* Run mechanism_digest on a closed-loop linkage fixture with crossCheckUrdf true: confirm closed-loop joint is preserved from headless MCP while URDF mismatch appears only as a cross-check warning. */
  }

  verification def <'VER-52'> VerifyDeskMemNetAuthGuard {
    subject endpoint : DeskMemNetTarget;
    objective {
      verify DeskMemNetWrite;
    }
    doc /* Run a mechanism_digest MemNet write through a mock Solidleaf public HTTPS face with the user's own Solidleaf credential and the user's configured own-graph id: confirm success and that the digest is written straight into the owning desk's working graph, creates no proposal, needs no Save and leaves the desk record unchanged. Reject the credential, and separately point the adapter at a plain HTTP address: confirm refusal before any write. Repeat for circuit_digest and schematic_digest with Copperleaf. Confirm that every connection goes to the owning desk's public face. */
  }

  verification def <'VER-105'> VerifyMemNetGraphIdCheck {
    subject endpoint : DeskMemNetTarget;
    objective {
      verify DeskMemNetWrite;
    }
    doc /* Configure an own-graph id. For each of mechanism_digest, circuit_digest, schematic_digest, graph_view, lesson storage and lesson transfer: make the owning mock desk serve a different graph id and confirm that the operation refuses, and that the desk receives only the read-only graph id request, with no graph content, lesson, write or new session. Repeat with a missing graph id and with no configured own-graph id: confirm the same refusal. Serve the configured own-graph id: confirm the operation proceeds through the owning desk adapter. */
  }

  verification def <'VER-106'> VerifyOwningDeskOnlyMemNet {
    subject endpoint : DeskMemNetTarget;
    objective {
      verify DeskMemNetWrite;
    }
    doc /* Configure an own-graph id. For each of mechanism_digest, circuit_digest, schematic_digest, graph_view, lesson storage and lesson transfer: monitor connections and confirm that the owning desk adapter contacts only that desk's public face. Offer a mock MemNet gateway and a mock MemNet engine, each serving the configured own-graph id: confirm neither is contacted. Make the owning desk face unavailable while another mock desk is available: confirm refusal with the owning desk's code, no fallback and nothing written. */
  }

  verification def <'VER-53'> VerifySolidleafStageAndConflict {
    subject proposal : SolidleafDigestProposal;
    objective {
      verify SolidleafProposalStaging;
    }
    doc /* Stage a mechanism digest to a mock Solidleaf desk on current rev, then repeat after advancing the desk rev on the same element: confirm clean stage on current rev and staleDeskBase / concurrentDeskConflict refusal without overwriting user annotations. In the Rust build confirm that staging goes only through the Solidleaf desk adapter. In the Rust build, with no Solidleaf public face but with another linked Solidleaf face available, run a non-dry mechanism_digest requesting staging: confirm staging refuses with solidleafFaceUnavailable, no other face receives a proposal, and nothing is written to the desk or to MemNet. Run the same as a dry run: confirm nothing is written. */
  }

  verification def <'VER-54'> VerifyNoAutoSaveInvariant {
    subject proposal : SolidleafDigestProposal;
    objective {
      verify HumanGatedSaveInvariant;
    }
    doc /* Inspect SolidleafAdapter, SolidleafStagePort and McpToolSet: confirm no saveDesk or merge operation is callable from mechanism_digest or inkmiragian. */
  }

  verification def <'VER-63'> VerifySolidleafUnmappedRefusalReason {
    subject proposal : SolidleafDigestProposal;
    objective {
      verify SolidleafUnmappedRefusalReason;
    }
    doc /* Make a mock Solidleaf desk refuse staging with unmapped code untestedVersion and a reason message naming the received and allowed versions, and repeat with another unmapped code and a different reason: confirm both the MCP tool and the CLI show each code together with its reason text. Repeat with a refusal that has no reason: confirm the code is shown. Include a test credential in the reason: confirm it is removed from the result. Confirm mapped refusals still report staleDeskBase, concurrentDeskConflict and entitlementDenied. */
  }

  verification def <'VER-64'> VerifySolidleafStagingBeforeMemNet {
    subject digester : MechanismDigest;
    objective {
      verify SolidleafStagingBeforeMemNet;
    }
    doc /* Run a non-dry mechanism_digest with stageToSolidleaf true against a mock Solidleaf desk and record call order: confirm staging precedes any MemNet session creation or graph write. Refuse with untestedVersion, staleBase and another unmapped code, and simulate a staging transport failure, each on a new document and on an existing document with changed content and prune true: confirm MemNet sessions, nodes, edges and recorded sessions are unchanged. In the Rust build, with no Solidleaf public face but with another linked Solidleaf face available, run a non-dry mechanism_digest requesting staging: confirm staging refuses with solidleafFaceUnavailable, no other face receives a proposal, and nothing is written to the desk or to MemNet. Run the same as a dry run: confirm nothing is written. Accept staging: confirm MemNet is written afterward. Run without stageToSolidleaf: confirm no design proposal is staged and, in the Rust build, the digest is written only through the Solidleaf desk adapter straight into Solidleaf's working graph without a Save; in the Node release confirm Solidleaf is not contacted. Run dryRun true: confirm neither is contacted for a write. Accept staging and fail the MemNet write: confirm the result reports the failure and the staged proposal id. */
  }

  verification def <'VER-65'> VerifySolidleafVersionCompatibility {
    subject proposal : SolidleafDigestProposal;
    objective {
      verify SolidleafVersionCompatibility;
      verify ExplicitDigestSchemaVersion;
    }
    doc /* Capture the proposal sent by mechanism_digest: confirm digestSchemaVersion is the string 1. Inspect the Solidleaf intake contract or run its test environment with a tested combination: confirm acceptance. Change each of solidcraftVersion, cadFormatVersion and digestSchemaVersion separately to an untested combination: confirm untestedVersion refusal with a reason message. Send a legacy proposal without digestSchemaVersion: confirm it is evaluated as digest schema 1. */
  }

  part mechanismVerificationPlan {
    part ver48 : VerificationCase { :>> id = "VER-48"; :>> exam = false; :>> covers = ("INK-R78", "INK-R81");
      :>> steps = "Run mechanism_digest dryRun true on hinge .sc fixture: confirm zero writes, sourceSha256, canonicalGraphHash, solved axis, DoF, mass, parameters and BOM counts, no geometry or credentials."; }
    part ver49 : VerificationCase { :>> id = "VER-49"; :>> exam = false; :>> covers = ("INK-R79");
      :>> steps = "Run mechanism_digest with SolidCraft CLI 0.77.0 and .sc format solidcraft/107, then use a test release whose allowlists contain several versions and run each listed CLI and format version: confirm every listed version is accepted. Separately run with a CLI version absent from the list and with a .sc format version absent from the list: confirm refusal with unpinnedSolidcraft / unknownFormatVersion respectively and zero MemNet or Solidleaf writes. Inspect the release and tool inputs: confirm only a tested inkmiragian release changes either allowlist."; }
    part ver50 : VerificationCase { :>> id = "VER-50"; :>> exam = false; :>> covers = ("INK-R80");
      :>> steps = "Re-run mechanism_digest on unchanged .sc across two openings: confirm noop true despite differing session document.revision."; }
    part ver51 : VerificationCase { :>> id = "VER-51"; :>> exam = false; :>> covers = ("INK-R82");
      :>> steps = "Run mechanism_digest on a closed-loop linkage with crossCheckUrdf true: confirm closed-loop joint comes from headless MCP and URDF is cross-check only."; }
    part ver52 : VerificationCase { :>> id = "VER-52"; :>> exam = false; :>> covers = ("INK-R83");
      :>> steps = "Test MemNet access through the owning desk public HTTPS face with an accepted and a rejected credential: confirm the desk authentication guards."; }
    part ver53 : VerificationCase { :>> id = "VER-53"; :>> exam = false; :>> covers = ("INK-R84");
      :>> steps = "Stage digest to mock Solidleaf desk on current and stale revs: confirm proposal creation on current rev and conflict refusal preserving user annotations on stale rev. In the Rust build, with no Solidleaf public face but with another linked Solidleaf face available, run a non-dry mechanism_digest requesting staging: confirm staging refuses with solidleafFaceUnavailable, no other face receives a proposal, and nothing is written to the desk or to MemNet. Run the same as a dry run: confirm nothing is written."; }
    part ver54 : VerificationCase { :>> id = "VER-54"; :>> exam = false; :>> covers = ("INK-R85");
      :>> steps = "Inspect SolidleafAdapter and tool registry: confirm zero Save or merge operations exist in inkmiragian."; }
    part ver63 : VerificationCase { :>> id = "VER-63"; :>> exam = false; :>> covers = ("INK-R97");
      :>> steps = "Make a mock Solidleaf desk refuse staging with unmapped code untestedVersion and a reason message naming the received and allowed versions, and repeat with another unmapped code and a different reason: confirm both the MCP tool and the CLI show each code together with its reason text. Repeat with a refusal that has no reason: confirm the code is shown. Include a test credential in the reason: confirm it is removed from the result. Confirm mapped refusals still report staleDeskBase, concurrentDeskConflict and entitlementDenied."; }
    part ver64 : VerificationCase { :>> id = "VER-64"; :>> exam = false; :>> covers = ("INK-R98");
      :>> steps = "Run a non-dry mechanism_digest with stageToSolidleaf true against a mock Solidleaf desk and record call order: confirm staging precedes any MemNet session creation or graph write. Refuse with untestedVersion, staleBase and another unmapped code, and simulate a staging transport failure, each on a new document and on an existing document with changed content and prune true: confirm MemNet sessions, nodes, edges and recorded sessions are unchanged. In the Rust build, with no Solidleaf public face but with another linked Solidleaf face available, run a non-dry mechanism_digest requesting staging: confirm staging refuses with solidleafFaceUnavailable, no other face receives a proposal, and nothing is written to the desk or to MemNet. Run the same as a dry run: confirm nothing is written. Accept staging: confirm MemNet is written afterward. Run without stageToSolidleaf: confirm no design proposal is staged and, in the Rust build, the digest is written only through the Solidleaf desk adapter straight into Solidleaf's working graph without a Save; in the Node release confirm Solidleaf is not contacted. Run dryRun true: confirm neither is contacted for a write. Accept staging and fail the MemNet write: confirm the result reports the failure and the staged proposal id."; }
    part ver65 : VerificationCase { :>> id = "VER-65"; :>> exam = false; :>> covers = ("INK-R99", "INK-R100");
      :>> steps = "Capture the proposal sent by mechanism_digest: confirm digestSchemaVersion is the string 1. Inspect the Solidleaf intake contract or run its test environment with a tested combination: confirm acceptance. Change each of solidcraftVersion, cadFormatVersion and digestSchemaVersion separately to an untested combination: confirm untestedVersion refusal with a reason message. Send a legacy proposal without digestSchemaVersion: confirm it is evaluated as digest schema 1."; }
  }
}

package InkmiragianMechanismSystem {
  private import ScalarValues::*;
  private import InkmiragianSystem::*;
  private import InkmiragianMechanismInterfaces::*;
  private import InkmiragianMechanismRequirements::*;
  private import InkmiragianMechanismBehaviour::*;
  private import InkmiragianMechanismDeploy::*;
  private import InkmiragianMechanismVerification::*;

  part def MechanismDigester :> Component {
    doc /* Local mechanism digester component driving tested SolidCraft headless MCP, writing to the user's MemNet only through the Solidleaf desk adapter and the Solidleaf public HTTPS face, and optionally staging to Solidleaf (INK-R78 to INK-R85). */
    port solidcraft : SolidCraftHeadlessPort;
    port memnet : DeskMemNetPort;
    port solidleaf : SolidleafStagePort;
    perform action digestFlow : MechanismDigestFlow;
  }

  part def SolidleafAdapter :> Component {
    doc /* Proposal-only adapter for the online Solidleaf working-graph desk; stages digest proposals and never saves (INK-R84, INK-R85). */
    attribute stub : Boolean = false;
    port stagePort : SolidleafStagePort;
  }

  part inkmiragianMechanismSlice {
    part mechanismDigester : MechanismDigester {
      :>> satisfies = ("INK-R78", "INK-R79", "INK-R80", "INK-R81", "INK-R82", "INK-R83", "INK-R84", "INK-R85", "INK-R97", "INK-R98", "INK-R100");
    }
    part solidleafAdapter : SolidleafAdapter {
      :>> satisfies = ("INK-R84", "INK-R85", "INK-R97", "INK-R99", "INK-R100");
    }
  }
  verification def <'VER-118'> VerifyMemNetThroughOwningDesk {
    subject endpoint : DeskMemNetTarget;
    objective {
      verify DeskMemNetWrite;
    }
    doc /* For each of mechanism_digest, circuit_digest, schematic_digest after Rust schematic parity, graph_view, lesson storage and lesson transfer: run the operation against mock public faces of the owning desks and confirm that every MemNet read and write goes through the owning desk adapter after the own-graph check. Make each owning desk face unavailable in turn: confirm that the operation refuses with that desk's code and that nothing is written to any desk or to MemNet. Restore the face: confirm the operation succeeds. For the three non-dry digests, confirm the digest goes straight into the owning desk's working graph without a proposal or a Save; for lesson storage and lesson transfer, confirm that lessons remain proposals until a human Save. Confirm that the Rust binary accepts no gateway address or gateway credential in configuration, environment or tool input. */
  }

}
