/*
  inkmiragian -- deployment nodes and links, draft 2026-12-18.
  Nothing here is live. Hosts named are the planned ones.
*/
package InkmiragianDeploy {
  private import ScalarValues::*;
  private import InkmiragianInterfaces::*;

  part def Node { attribute name : String; }

  part def CustomerMachine :> Node {
    doc /* Runs inkmiragian, the agent, git, gh and the keychain. The only place a token lives (INK-R16). */
    attribute listensOnNetwork : Boolean = false;  /* mcp and non-view CLI open no listener; atelier view binds 127.0.0.1 only, never remote (INK-R32, INK-R43); HTTP MCP later (INK-R03) */
  }
  part def AccountService :> Node {
    doc /* inkmirage-account at account.inkmirage.xyz. Device auth endpoints OPEN (INK-R29). */
    attribute implementedHere : Boolean = false;
  }
  part def OnlineDesk :> Node {
    attribute desk : DeskId;
    attribute acceptsAccountToken : Boolean = false;  /* open, desk side */
  }
  part def PartsDictionary :> Node {
    doc /* Datumleaf at datumleaf.inkmirage.xyz. Public reads, no credential (INK-R39, R40). */
    attribute acceptsAccountToken : Boolean = false;
  }
  part def ToDictionary :> Link { doc /* read-only MCP calls, no credential, no repo data */ }
  part def AtelierService :> Node {
    doc /* Atelier at atelier.inkmirage.xyz. Read-only calls (changes, read) with the user's Atelier key and read-only UserTicket from KeyStore or stdin (INK-R46). */
    attribute acceptsAccountToken : Boolean = false;
  }
  part def ToAtelier :> Link { doc /* read-only MCP calls (changes, read), Bearer Atelier key and UserTicket, no repo data (INK-R46) */ }
  part def LoopbackViewHttp :> Link {
    doc /* v1 human visual Atelier desk: 127.0.0.1 only, GET-only read-only local web page, no remote listener (INK-R43) */
    attribute viaHttps : Boolean = false;
  }
  part def SchematicDigestPackage :> Node {
    doc /* Reference package for the Node release: the Rust build ports its schematic reader to Rust and never spawns Node (INK-R58). The Node release remains the supported path for schematic digests until the Rust reader passes parity. */
  }
  part def ToSchematicDigest :> Link {
    doc /* Only the Node release calls the schematic-digest package in process. The Rust build ports the reader and has no call to this package (INK-R58). */
    attribute viaHttps : Boolean = false;
  }

  part def SharedMemNetGateway :> Node {
    doc /* The one MemNet gateway shared by all SysteMirage products. systemiragian reaches the user's own MemNet only through it, on loopback or on the user's own tailnet host, after the host allowlist and graph id checks (INK-R32, INK-R83). Derived from inkmirage-platform@95fcc9ec58315c44e7fe9a9bef8b89039c1e1d63 SM-R-22. */
  }
  part def ToSharedMemNetGateway :> Link {
    doc /* MemNet reads and writes of the digests, graph_view and lesson storage, only to the shared MemNet gateway (INK-R83, INK-R91, INK-R139, INK-R140). */
  }

  part def GitHostNode :> Node {
    doc /* Customer's own git remote. inkmiragian never holds its credentials (INK-R20). */
  }
  part def CiRunner :> Node {
    doc /* Customer's CI. Runs stamp verify with no token, no network (INK-R19). */
    attribute hasDeskToken : Boolean = false;
  }

  part def Link {
    attribute viaHttps : Boolean = true;
    attribute carriesRepoData : Boolean = false;
  }
  part def LoopbackStdio :> Link { doc /* agent to inkmiragian, process pipe; no network */ attribute viaHttps : Boolean = false; }
  part def LoopbackHttp :> Link { doc /* LATER, not v1: 127.0.0.1, local token (INK-R03) */ attribute viaHttps : Boolean = false; }
  part def ToAccount :> Link { doc /* device flow, refresh, revoke, introspect */ }
  part def ToDesk :> Link { doc /* Bearer per request; no repo data (INK-R21) */ }
  part def ToGit :> Link { doc /* by the customer's git and gh, not by inkmiragian code */ }

  part inkmiragianDeployment {
    part customer : CustomerMachine { :>> name = "customer machine"; }
    part account : AccountService { :>> name = "inkmirage-account"; }
    part sysmledgeDesk : OnlineDesk { :>> name = "SysMLEdge desk"; :>> desk = DeskId::sysmledge; }
    part endleafDesk : OnlineDesk { :>> name = "Endleaf"; :>> desk = DeskId::endleaf; }
    part copperleafDesk : OnlineDesk { :>> name = "Copperleaf"; :>> desk = DeskId::copperleaf; }
    part datumleaf : PartsDictionary { :>> name = "Datumleaf parts dictionary"; }
    part solidleafDesk : OnlineDesk { :>> name = "Solidleaf"; :>> desk = DeskId::solidleaf; }
    part syngraphDesk : OnlineDesk { :>> name = "Syngraph"; :>> desk = DeskId::syngraph; }
    part dictionaryLink : ToDictionary;
    part atelier : AtelierService { :>> name = "Atelier"; }
    part atelierLink : ToAtelier;
    part atelierViewLink : LoopbackViewHttp;
    part schematicDigestPackage : SchematicDigestPackage { :>> name = "schematic-digest package"; }
    part schematicDigestLink : ToSchematicDigest;
    part memnetGateway : SharedMemNetGateway { :>> name = "shared MemNet gateway"; }
    part memnetGatewayLink : ToSharedMemNetGateway;
    part gitHost : GitHostNode { :>> name = "git remote"; }
    part ci : CiRunner { :>> name = "CI"; }
    part agentLink : LoopbackStdio;
    part accountLink : ToAccount;
    part deskLink : ToDesk;
    part gitLink : ToGit;
  }
}
