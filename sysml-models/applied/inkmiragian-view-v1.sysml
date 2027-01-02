/*
  inkmiragian -- local, read-only view of a SysMLEdge desk's working graph
  (the MemNet-based graph that is the desk's working truth), built from data
  inkmiragian already reads from the desk's public face.
  Supersedes the earlier saved content of this file, which specified a viewer
  of SysML v2 text driven by an external renderer binary.
  Spec42 (https://github.com/elan8/spec42, MIT, Copyright (c) 2026 Elan8) is a
  design reference only: no dependency, binary, fork or crate (INK-R106, INK-R107).
*/

package InkmiragianModelViewInterfaces {
  private import ScalarValues::*;

  enum def GraphViewKind {
    doc /* Working-graph views adapted from the Spec42 view kinds (INK-R104): overview from General View and Grid View, neighbourhood from Interconnection View, traversal from Action Flow, State Transition and Sequence views, outline from Browser View. Geometry View has no working-graph counterpart. */
    enum overview; enum neighbourhood; enum traversal; enum outline;
  }
  enum def GraphViewFormat {
    doc /* html: a self-contained local page. text: terminal output. json: the stable JSON view format (INK-R109). */
    enum html; enum text; enum json;
  }
  enum def GraphViewSource {
    doc /* desk: read-only desk graph reads (gql, pin_map) through the linked desk. memnet: the user's own MemNet session holding that desk's graph at a recorded desk rev, read in the Rust build only through that desk's adapter (INK-R102). */
    enum desk; enum memnet;
  }
  enum def GraphViewRefusalCode {
    enum graphSourceMissing; enum stampMissing; enum legacyStamp; enum stalePull; enum deskRevMoved;
    enum graphRevUnknown; enum nodeNotFound; enum unsupportedView; enum unknownKindFilter;
    enum viewOutputExists; enum memnetUnavailable;
  }

  attribute def GraphViewInput {
    doc /* Input of inkmiragian view and graph_view. No credential field (INK-R101, INK-R103). */
    attribute rootDirectory : String = ".";
    attribute desk : String[0..1];
    attribute source : GraphViewSource = GraphViewSource::desk;
    attribute memnetSession : String[0..1];
    attribute viewKind : GraphViewKind = GraphViewKind::overview;
    attribute fromNode : String[0..1] { doc /* Chosen start node for neighbourhood and traversal. */ }
    attribute depth : Integer = 1;
    attribute nodeKinds : String[0..*];
    attribute edgeKinds : String[0..*];
    attribute outputFormat : GraphViewFormat = GraphViewFormat::html;
    attribute outputFile : String[0..1] { doc /* CLI only; never overwrites an existing file. */ }
  }
  attribute def GraphViewNode {
    attribute nodeId : String;
    attribute kind : String;
    attribute label : String;
  }
  attribute def GraphViewEdge {
    attribute fromNode : String;
    attribute toNode : String;
    attribute kind : String;
  }
  attribute def GraphViewResult {
    doc /* The stable JSON view format and the data behind the html and text output (INK-R109). */
    attribute formatVersion : String = "inkmiragian-graph-view/1";
    attribute deskProject : String;
    attribute deskRevision : String;
    attribute stampRevision : String[0..1];
    attribute source : GraphViewSource;
    attribute viewKind : GraphViewKind;
    attribute nodes : GraphViewNode[0..*];
    attribute edges : GraphViewEdge[0..*];
    attribute truncated : Boolean = false;
    attribute content : String;
    attribute warnings : String[0..*];
  }
  attribute def GraphViewRefusal {
    attribute code : GraphViewRefusalCode;
    attribute detail : String;
    attribute supportedKinds : GraphViewKind[0..*];
  }
  action def GraphView {
    doc /* Local, read-only view of a desk working graph (INK-R101 to INK-R110). */
    in input : GraphViewInput;
    out result : GraphViewResult;
  }
}


package InkmiragianModelViewRequirements {
  private import ScalarValues::*;
  private import InkmiragianInterfaces::*;
  private import InkmiragianRequirements::*;
  private import InkmiragianModelViewInterfaces::*;

  requirement <'INK-R101'> GraphViewCommand : InkReq {
    subject viewer : GraphView;
    attribute requirementId : String = "INK-R101";
    doc /* inkmiragian SHALL expose the local working-graph view as the CLI command inkmiragian view [desk] and as the stdio MCP tool graph_view, with identical inputs and results; the MCP tool is named graph_view, not model_view, because it shows a desk working graph and not a model document. With no chosen node it shows the overview; with a chosen node it shows that node's neighbourhood or traversal. The CLI writes to standard output unless --output names a new local file, which it creates without overwriting any existing file; graph_view returns the content, writes no user file and is annotated read-only. The existing inkmiragian atelier view command SHALL stay unchanged. */
    doc /* Reason: Follows the shared CLI and MCP pattern, names the tool after what it shows, and protects local files. Reuses the INK-R101 slot. */
    :>> method = InkmiragianInterfaces::VerificationMethod::test;
    :>> verifiedBy = ("VER-66");
    :>> group = "graph-view";
  }

  requirement <'INK-R102'> GraphViewSource : InkReq {
    subject viewer : GraphView;
    attribute requirementId : String = "INK-R102";
    doc /* systemiragian shall let agents ask the owning desk, for its graph or its MemNet data, for only the nodes or graph slices they need, selecting nodes by identifier or kind and limiting related nodes by depth, and receive a bounded response containing only that selection. */
    requirement previousBehaviour {
      doc /* inkmiragian view and graph_view SHALL build the view only from working-graph data that inkmiragian already reads from the desk through its read-only desk graph reads (gql and pin_map, relayed by desk_call) or from the user's own MemNet, and SHALL NOT parse or render SysML v2 text. From the desk they read nodes and edges with gql, and a neighbourhood or traversal from a chosen node with pin_map at the requested depth. From MemNet they read the session that holds that desk's graph with bounded reads (gql-read, pin_map); in the Rust build these reads go only through that same desk's adapter. They read the local stamp sysml-models/.desk-rev only for the desk project and revision it records, and verify the listed files as stamp_verify does. */
    }
    doc /* Reason: The desk working graph, not the SysML mirror text, is what the user wants to see, and using existing reads adds no new data path. Reuses the INK-R102 slot. Derived from inkmirage-platform@d909f319 SM-R-9, a requirement of the platform under SM-R-1. This uses the existing read-only graph reads and filters (INK-R102, INK-R103, INK-R104) and read-only desk calls (INK-R11). In the Rust build, each desk owns its own graph: graph_view reads that desk's graph, including its MemNet data, only through that desk's adapter, defaulting to SysMLEdge when no desk is named, and passes the own-graph check of INK-R83 through that desk. While that desk's face is unavailable, the read refuses with that desk's code. The maximum traversal depth SHALL be 5, the deepest neighbourhood the desk graph read requests; a deeper request SHALL be read to depth 5 and marked truncated. One desk graph read SHALL return at most 150 rows, and one MemNet graph read at most 500 rows; a read cut by its cap SHALL be marked truncated. */
    requirement memnetRevision {
      doc /* A MemNet source SHALL be used only when the session records the desk project and desk revision of its graph; otherwise the view SHALL refuse with graphRevUnknown. */
    }
    requirement staleOrUnstamped {
      doc /* When the local stamp is missing (stampMissing), is a legacy single-file stamp (legacyStamp), or a listed file differs from its stamped sha256 or is missing (stalePull), the view SHALL refuse with that code and a message naming the stamp path and the next step, and SHALL render nothing. */
    }
    requirement deskMoved {
      doc /* When a desk read reports a desk revision different from the stamp revision, the view SHALL refuse with deskRevMoved, naming both revisions, unless the caller asks to view the current desk revision. */
    }
    :>> method = InkmiragianInterfaces::VerificationMethod::test;
    :>> verifiedBy = ("VER-67", "VER-108");
    :>> group = "graph-view";
  }

  requirement <'INK-R103'> GraphViewReadOnly : InkReq {
    subject viewer : GraphView;
    attribute requirementId : String = "INK-R103";
    doc /* inkmiragian view and graph_view SHALL be read-only: they SHALL write nothing to any desk or to MemNet, SHALL leave the pulled files, the stamp and git state unchanged, and SHALL call only read operations. Every edit SHALL go through the existing desk-gated proposal path, and saving or applying an edit SHALL remain a human Save. */
    doc /* Reason: Viewing must not become a second editing path. Reuses the INK-R103 slot. */
    :>> method = InkmiragianInterfaces::VerificationMethod::test;
    :>> verifiedBy = ("VER-68");
    :>> group = "graph-view";
  }

  requirement <'INK-R104'> GraphViewKinds : InkReq {
    subject viewer : GraphView;
    attribute requirementId : String = "INK-R104";
    doc /* systemiragian shall let agents page through responses from its digest, desk and graph tools, with each tool response capped at 256 KiB (262144 bytes); anything beyond that SHALL be paged, with each page capped at 256 KiB and each incomplete response indicating how to retrieve the next page. */
    requirement previousBehaviour {
      doc /* inkmiragian view and graph_view SHALL offer four working-graph views adapted from the Spec42 view kinds: overview (all nodes and edges read, as General View and Grid View show a whole model), neighbourhood (the nodes and edges within a depth of a chosen node, as Interconnection View shows connected elements), traversal (the paths followed from a chosen node along edges up to a depth, as Action Flow, State Transition and Sequence views follow flows), and outline (nodes by containment, as Browser View shows the element tree). Each view SHALL show every node with its kind and label and every edge with its kind and direction. */
    }
    doc /* Reason: Spec42's view kinds are a proven set for model browsing; adapted to graph nodes and edges they cover what a desk working graph needs. Geometry View is left out because a working graph has no geometry. Reuses the INK-R104 slot. Derived from inkmirage-platform@d909f319 SM-R-9, a requirement of the platform under SM-R-1. Existing read caps only mark a graph view truncated (INK-R104) or refuse a graph write above the target session's row cap (INK-R55, INK-R78, INK-R91); those write caps remain separate. Paging attributes added to the JSON view format keep its stable fields (INK-R109). If the compact result of schematic_digest exceeds the cap, the Rust schematic reader provides the same bounded result as the schematic-digest reference so that INK-R58 still holds. The response size cap is 256 KiB, and each page is at most 256 KiB. This byte cap also bounds the content sent to an AI agent; there is no separate AI token budget. */
    requirement kindFilters {
      doc /* The caller SHALL be able to filter any view by one or more node kinds and one or more edge kinds; an edge SHALL be shown only when both its ends are shown. */
    }
    requirement depth {
      doc /* Neighbourhood and traversal SHALL take a depth of at least 1 with a default of 1, and SHALL mark the result truncated when a desk or MemNet read cap cuts it. */
    }
    :>> method = InkmiragianInterfaces::VerificationMethod::test;
    :>> verifiedBy = ("VER-69", "VER-109");
    :>> group = "graph-view";
  }

  requirement <'INK-R105'> GraphViewRefusals : InkReq {
    subject viewer : GraphView;
    attribute requirementId : String = "INK-R105";
    doc /* When a caller requests an unknown view kind, a node that is not in the graph, or a node or edge kind that the graph does not contain, inkmiragian view and graph_view SHALL refuse with unsupportedView, nodeNotFound or unknownKindFilter, naming the requested value and the supported or known values, and SHALL render no substitute view. The CLI SHALL exit 2 for such a caller input error; graph_view SHALL return the same code as an MCP error. */
    doc /* Reason: A silent fallback would show the user a different view from the one requested. Reuses the INK-R105 slot. */
    :>> method = InkmiragianInterfaces::VerificationMethod::test;
    :>> verifiedBy = ("VER-70");
    :>> group = "graph-view";
  }

  requirement <'INK-R106'> GraphViewRendering : InkReq {
    subject viewer : GraphView;
    attribute requirementId : String = "INK-R106";
    doc /* inkmiragian view and graph_view SHALL render with code inside the inkmiragian package only: a self-contained HTML page with inline SVG served on 127.0.0.1 by a loopback, GET-only local server in the pattern of inkmiragian atelier view, terminal text, or the JSON view format. They SHALL reuse the page, SVG drawing and loopback server code of the existing atelier view where it fits. They SHALL NOT use an external binary, a fork, a native crate or a new runtime dependency. */
    doc /* Reason: The atelier view already draws a read-only node and edge graph locally with no dependency, so reusing it is lighter than any new renderer. The earlier content of this slot, a pinned external renderer binary, is superseded. Reuses the INK-R106 slot. */
    requirement layout {
      doc /* The layout SHALL be a small layered layout written inside systemiragian, in place of the ELK layout engine (elkrs) that Spec42 uses; the JavaScript port elkjs SHALL NOT be added, because it unpacks to about 8 MB against about 205 KB for the whole inkmiragian package and is licensed EPL-2.0 OR GPL-3.0-or-later, unlike inkmiragian's Apache-2.0. */
    }
    :>> method = InkmiragianInterfaces::VerificationMethod::test;
    :>> verifiedBy = ("VER-71");
    :>> group = "graph-view";
  }

  requirement <'INK-R107'> GraphViewDesignReferenceCredit : InkReq {
    subject viewer : GraphView;
    attribute requirementId : String = "INK-R107";
    doc /* Spec42 (https://github.com/elan8/spec42, MIT, Copyright (c) 2026 Elan8) SHALL be a design reference only. When any Spec42 code is adapted into inkmiragian, the inkmiragian repository and every published package SHALL keep Spec42's complete unmodified MIT license text with its copyright notice and SHALL credit Spec42 with a link to its repository. When no Spec42 code is adapted, no Spec42 notice is required, and the documentation MAY credit Spec42 as the design reference. */
    doc /* Reason: MIT requires the copyright and permission notice in copies or substantial portions of the software; ideas alone carry no such duty. The earlier content of this slot required the notice for a shipped renderer and is superseded. Reuses the INK-R107 slot. */
    :>> method = InkmiragianInterfaces::VerificationMethod::inspection;
    :>> verifiedBy = ("VER-72");
    :>> group = "graph-view";
  }

  requirement <'INK-R108'> GraphViewOfflinePrivacy : InkReq {
    subject viewer : GraphView;
    attribute requirementId : String = "INK-R108";
    doc /* inkmiragian view and graph_view SHALL render entirely on the user's PC. They SHALL read the viewed desk's graph and its MemNet data only through that desk's adapter; when no desk is named they SHALL use SysMLEdge. While that desk's face is unavailable, including offline, they SHALL refuse with that desk's code; when the desk holds no such graph they SHALL refuse with graphSourceMissing, naming the desk and MemNet sources; they SHALL NOT rebuild the graph from the pulled SysML text. They SHALL send no data anywhere except the user's own read calls to that desk through its adapter, SHALL pass no credential to the page or the output, and the HTML output SHALL be self-contained with no external resources. */
    doc /* Reason: The working graph is the user's design data; viewing must not disclose it or depend on a hosted renderer. The last pull holds the SysML mirror and the stamp, not the graph, so viewing reads the graph through the owning desk. The shared MemNet gateway exists only inside the operator's private network and is never public, so a user's PC cannot reach it. Only the desks use that gateway; systemiragian uses the desks' public faces. Reuses the INK-R108 slot. */
    requirement loopbackOnly {
      doc /* A local page server SHALL bind 127.0.0.1 only, answer GET only and refuse a foreign Host header, as the atelier view server does. */
    }
    :>> method = InkmiragianInterfaces::VerificationMethod::test;
    :>> verifiedBy = ("VER-73");
    :>> group = "graph-view";
  }

  requirement <'INK-R109'> GraphViewJsonFormat : InkReq {
    subject viewer : GraphView;
    attribute requirementId : String = "INK-R109";
    doc /* inkmiragian view and graph_view SHALL be able to emit every view as a stable JSON view format, inkmiragian-graph-view/1, adapted from the Spec42 JSON view export: format version, desk project, desk revision, stamp revision, source, view kind, chosen node and depth, kind filters, nodes (id, kind, label), edges (from, to, kind), a truncated flag and warnings, with fixed field names and order. A change that removes or renames a field SHALL change the format version. */
    doc /* Reason: Agents and CI checks need a machine-readable view that stays comparable between runs. New slot. */
    :>> method = InkmiragianInterfaces::VerificationMethod::test;
    :>> verifiedBy = ("VER-74");
    :>> group = "graph-view";
  }

  requirement <'INK-R110'> GraphViewSingleEngine : InkReq {
    subject viewer : GraphView;
    attribute requirementId : String = "INK-R110";
    doc /* The CLI, the MCP tool and CI checks SHALL share one view engine that selects the source, checks the stamp, reads the graph, applies the view kind, depth and filters, lays out the result and emits html, text or json, as Spec42 uses one engine for its CLI, editor and checks; the same input SHALL give byte-identical JSON from each caller. */
    doc /* Reason: One engine keeps the three callers consistent and lets CI check the view without a display. New slot. */
    requirement revAndStampShown {
      doc /* Every output SHALL show the desk project, the desk revision of the graph and the stamp revision, and SHALL mark a MemNet source as such. */
    }
    :>> method = InkmiragianInterfaces::VerificationMethod::test;
    :>> verifiedBy = ("VER-75");
    :>> group = "graph-view";
  }

}
package InkmiragianModelViewVerification {
  private import ScalarValues::*;
  private import InkmiragianModelViewInterfaces::*;
  private import InkmiragianModelViewRequirements::*;

  verification def <'VER-66'> VerifyGraphViewCommand {
    subject viewer : GraphView;
    objective {
      verify GraphViewCommand;
    }
    doc /* Run inkmiragian view and graph_view on the same desk graph: confirm identical overview, neighbourhood and JSON results, CLI standard output by default, creation of a new --output file, and refusal to overwrite an existing file, a pulled file or sysml-models/.desk-rev. Confirm graph_view is listed and annotated read-only, model_view is not listed, and inkmiragian atelier view is unchanged. */
  }

  verification def <'VER-67'> VerifyGraphViewSource {
    subject viewer : GraphView;
    objective {
      verify GraphViewSource;
    }
    doc /* View a desk graph from the desk and from a MemNet session that records its desk revision; confirm the nodes and edges match the desk's gql and pin_map replies and that no SysML text is parsed. Repeat with a missing stamp, a legacy stamp, a locally edited listed file, a missing listed file, a MemNet session without a recorded desk revision and a desk revision newer than the stamp: confirm the matching refusal code and message, and no output. */
  }

  verification def <'VER-68'> VerifyGraphViewReadOnly {
    subject viewer : GraphView;
    objective {
      verify GraphViewReadOnly;
    }
    doc /* Record desk, MemNet, working tree and git state before and after viewing and refused calls; confirm no change. Record the desk and MemNet calls and confirm only read operations are used. Inspect the documentation and confirm edits are directed to desk-gated proposals with human Save. */
  }

  verification def <'VER-69'> VerifyGraphViewKinds {
    subject viewer : GraphView;
    objective {
      verify GraphViewKinds;
    }
    doc /* Render each of the four views of a fixture desk graph, with a chosen node at depths 1 and 2 for neighbourhood and traversal; confirm nodes, kinds, labels, edge kinds and directions. Apply node-kind and edge-kind filters and confirm only matching nodes and edges with shown ends remain. Use a graph above a read cap and confirm truncated is set. */
  }

  verification def <'VER-70'> VerifyGraphViewRefusals {
    subject viewer : GraphView;
    objective {
      verify GraphViewRefusals;
    }
    doc /* Request an unknown view kind, a node not in the graph, and an unknown node kind and edge kind: confirm the matching refusal code, the requested value, the supported or known values, no output file, CLI exit code 2 and an MCP error. */
  }

  verification def <'VER-71'> VerifyGraphViewRendering {
    subject viewer : GraphView;
    objective {
      verify GraphViewRendering;
    }
    doc /* Inspect package contents and dependencies: confirm no external binary, fork, native crate, elkjs or other new runtime dependency. Render html and text output and confirm a self-contained SVG page and terminal text. Compare the page and server code with the atelier view code and record which parts are reused. */
  }

  verification def <'VER-72'> VerifyGraphViewDesignReferenceCredit {
    subject viewer : GraphView;
    objective {
      verify GraphViewDesignReferenceCredit;
    }
    doc /* Inspect the source for adapted Spec42 code. If any is present, pack inkmiragian and confirm the complete MIT text with Copyright (c) 2026 Elan8 and the Spec42 credit in the repository and the package. If none is present, confirm no Spec42 binary, crate or dependency is shipped. */
  }

  verification def <'VER-73'> VerifyGraphViewOfflinePrivacy {
    subject viewer : GraphView;
    objective {
      verify GraphViewOfflinePrivacy;
    }
    doc /* For each desk, view its graph and confirm that connections go only to that desk through its adapter; with no desk named, confirm SysMLEdge. With no graph on the desk, confirm graphSourceMissing. Disable outside networking: confirm that the view refuses with that desk's code and connects to nothing else. Confirm that the page server binds 127.0.0.1 only, answers GET only, refuses a foreign Host header, and that no output contains a credential or an external resource. */
  }

  verification def <'VER-74'> VerifyGraphViewJsonFormat {
    subject viewer : GraphView;
    objective {
      verify GraphViewJsonFormat;
    }
    doc /* Emit each view as JSON and confirm the format version inkmiragian-graph-view/1 and every listed field in the fixed order, including desk and stamp revisions, filters, truncated and warnings. Compare with a stored fixture and confirm byte-identical output on repeated runs. */
  }

  verification def <'VER-75'> VerifyGraphViewSingleEngine {
    subject viewer : GraphView;
    objective {
      verify GraphViewSingleEngine;
    }
    doc /* Run the same view through the CLI, graph_view and a CI check with no display; confirm byte-identical JSON, and that each output shows the desk project, desk revision and stamp revision, with a MemNet source marked. Inspect the code and confirm all three call the same view engine. */
  }

  verification def <'VER-108'> VerifySelectiveGraphContext {
    subject viewer : InkmiragianModelViewInterfaces::GraphView;
    objective {
      verify GraphViewSource;
    }
    doc /* Against a mock desk serving both its desk graph and its MemNet data for the same graph, through that desk's adapter, request a named node, a node kind filter, and the neighbourhood of a node at a chosen depth. Confirm each response contains only the requested nodes and the relations included by the selection, and that the source is asked only for that bounded read. Request a depth above 5 and a selection above 150 rows, and confirm the response is limited or refused and is marked accordingly. Confirm no read writes to either source. */
  }

  verification def <'VER-109'> VerifyBoundedPagedResponses {
    subject viewer : InkmiragianModelViewInterfaces::GraphView;
    objective {
      verify GraphViewKinds;
    }
    doc /* Use a test digest tool, desk diff tool, desk call and graph view against small and large fixtures. Confirm a small response is returned whole and marked complete, and that a response of exactly 256 KiB (262144 bytes) is returned whole. Confirm that a response larger than 256 KiB is paged. For each large response, measure every page and confirm it is at most 256 KiB. Follow the next-page indications over unchanged data and confirm all parts are returned exactly once, with the last page marked complete. */
  }

}
package InkmiragianModelViewBehaviour {
  action def GraphViewFlow {
    doc /* A refusal stops the view and renders nothing (INK-R101 to INK-R110). */
    action checkLocalStamp;
    action selectGraphSource;
    action readWorkingGraph;
    action applyViewKindDepthAndFilters;
    action layOutGraph;
    action emitHtmlTextOrJson;
    first checkLocalStamp then selectGraphSource;
    first selectGraphSource then readWorkingGraph;
    first readWorkingGraph then applyViewKindDepthAndFilters;
    first applyViewKindDepthAndFilters then layOutGraph;
    first layOutGraph then emitHtmlTextOrJson;
  }
}

package InkmiragianModelViewDeploy {
  private import ScalarValues::*;
  private import InkmiragianDeploy::*;
  private import InkmiragianModelViewInterfaces::*;

  part def GraphViewLoopbackPage :> Node {
    doc /* Optional local page server on the user's PC, bound to 127.0.0.1 only (INK-R106, INK-R108). */
    attribute bindHost : String = "127.0.0.1";
  }
}

package InkmiragianModelViewSystem {
  private import InkmiragianSystem::*;
  private import InkmiragianModelViewInterfaces::*;
  private import InkmiragianModelViewBehaviour::*;

  part def GraphViewer :> Component {
    doc /* Local read-only view of a desk working graph (INK-R101 to INK-R110). */
    perform action viewFlow : GraphViewFlow;
  }
  part inkmiragianGraphViewSlice {
    part graphViewer : GraphViewer {
      :>> satisfies = ("INK-R101", "INK-R102", "INK-R103", "INK-R104", "INK-R105", "INK-R106", "INK-R107", "INK-R108", "INK-R109", "INK-R110");
    }
  }
}
