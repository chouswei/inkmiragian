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
    doc /* Real, read-only (INK-R39, R40). Relays the 9 public read tools of https://datumleaf.inkmirage.xyz/mcp through desk_call; refuses prepare_write, submit_write and unknown tools notReadOnly; sends no credential. status, diff and pull refuse: Datumleaf has no export and no stamp. */
    attribute stub : Boolean = false;
    attribute readOnlyTools : String[9] = ("resolve_part", "get_specs", "compare_parts", "search_by_spec", "cite", "list_parameters", "get_source", "explain_discrepancy", "get_history");
  }
  part def KeyStore :> Component { doc /* Token store: OS keychain; with none usable, a 0600 file with one stderr notice; INKMIRAGIAN_KEYCHAIN=keychain refuses noKeychain, =file uses the file with no notice. Never read by a tool (INK-R16, R17). Name kept from the brief; holds account tokens. */ }
  part def GitBridge :> Component { doc /* Wraps customer's git and gh. */ }
  part def StampModule :> Component { doc /* Read, write, verify .desk-rev. */ }
  part def AuthClient :> Component { doc /* Device flow client for inkmirage-account (open dependency). */ port account : AccountDeviceAuthPort; port desk : DeskTokenPort; }
  part def GuiPlaceholder :> Component { doc /* Later, read only. */ }

  part inkmiragian {
    part core : Core { :>> satisfies = ("INK-R01","INK-R33"); }
    part mcpServer : McpServer { :>> satisfies = ("INK-R02","INK-R05","INK-R06","INK-R07","INK-R08","INK-R11","INK-R12","INK-R17","INK-R28","INK-R38"); }
    part cli : Cli { :>> satisfies = ("INK-R04","INK-R15","INK-R26","INK-R41"); }
    part adapterInterface : AdapterInterface { :>> satisfies = ("INK-R23","INK-R24"); }
    part sysmledge : SysmledgeAdapter { :>> satisfies = ("INK-R23"); }
    part endleaf : EndleafAdapter { :>> satisfies = ("INK-R24"); }
    part copperleaf : CopperleafAdapter { :>> satisfies = ("INK-R24"); }
    part datumleaf : DatumleafAdapter { :>> satisfies = ("INK-R39", "INK-R40"); }
    part keyStore : KeyStore { :>> satisfies = ("INK-R16","INK-R17","INK-R30"); }
    part gitBridge : GitBridge { :>> satisfies = ("INK-R08","INK-R09","INK-R13","INK-R20","INK-R21","INK-R37"); }
    part stamp : StampModule { :>> satisfies = ("INK-R10","INK-R18","INK-R19","INK-R37"); }
    part authClient : AuthClient { :>> satisfies = ("INK-R14","INK-R15","INK-R22","INK-R29"); }
    part gui : GuiPlaceholder { :>> satisfies = ("INK-R25"); }
  }

  part externalActors {
    part agent;     /* Claude Code, Cursor: drives the MCP server, never sees credentials */
    part human;     /* customer: approves login in browser, merges PR */
    part ci;        /* verifies stamp, no token */
  }
}
