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
    attribute listensOnNetwork : Boolean = false;  /* v1 stdio only, INK-R32; HTTP later, INK-R03 */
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
    part endleafDesk : OnlineDesk { :>> name = "Endleaf (stub)"; :>> desk = DeskId::endleaf; }
    part copperleafDesk : OnlineDesk { :>> name = "Copperleaf (define-only)"; :>> desk = DeskId::copperleaf; }
    part datumleaf : PartsDictionary { :>> name = "Datumleaf parts dictionary"; }
    part dictionaryLink : ToDictionary;
    part gitHost : GitHostNode { :>> name = "git remote"; }
    part ci : CiRunner { :>> name = "CI"; }
    part agentLink : LoopbackStdio;
    part accountLink : ToAccount;
    part deskLink : ToDesk;
    part gitLink : ToGit;
  }
}
