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

  part def Component { doc /* One buildable part. satisfies lists the INK-R ids it must meet. */ attribute satisfies : String[1..*]; }

  part def Core :> Component { doc /* Sync logic behind injected DeskAdapter, ClientFs and Runner. */ }
  part def McpServer :> Component { doc /* stdio only in v1; loopback HTTP later (INK-R03). */ perform action tools : McpToolSet; }
  part def Cli :> Component { doc /* Thin layer over Core. */ }
  part def AdapterInterface :> Component { port adapterPort : DeskAdapterPort; }
  part def SysmledgeAdapter :> Component { doc /* Real (INK-R23). */ attribute stub : Boolean = false; }
  part def EndleafAdapter :> Component { doc /* Interface stub (INK-R24). */ attribute stub : Boolean = true; }
  part def CopperleafAdapter :> Component { doc /* Interface stub, define-only desk (INK-R24). */ attribute stub : Boolean = true; }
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
    doc /* Reads schematics with the Rust schematic reader and returns the same result as the schematic-digest reference; until that reader passes parity, refuses with notYetPorted. Calls no Node package and reaches the user's MemNet only through the shared MemNet gateway (INK-R48, INK-R58, INK-R83). */
  }

  part inkmiragian {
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
}
