/*
  systemiragian -- network from systemiragian on the user's PC to Copperleaf.
  Resolves the open product-line item on that network (public issue 49):
  owner decision, public web over HTTPS with the user's own Copperleaf desk key.
*/

package SystemiragianCopperleafNetworkInterfaces {
  private import ScalarValues::*;

  enum def CopperleafNetwork {
    doc /* Network over which systemiragian on the user's PC reaches Copperleaf (INK-R127). */
    enum publicWeb;
  }

  port def CopperleafPublicWebPort {
    doc /* MCP over HTTPS on the public web to the configured Copperleaf desk URL, authenticated with the user's own Copperleaf desk key sent as a Bearer credential; reads the saved baseline and stages proposals, with no Save operation (INK-R94, INK-R127). */
    attribute network : CopperleafNetwork = CopperleafNetwork::publicWeb;
    attribute transport : String = "MCP over HTTPS";
    attribute credential : String = "user's own Copperleaf desk key";
  }
}

package SystemiragianCopperleafNetworkDeploy {
  private import ScalarValues::*;
  private import InkmiragianDeploy::*;
  private import SystemiragianCopperleafNetworkInterfaces::*;

  part def CopperleafOnlineDesk :> Node {
    doc /* Online Copperleaf circuit working-graph desk, reached from systemiragian on the user's PC over the public web (INK-R127). */
    attribute network : CopperleafNetwork = CopperleafNetwork::publicWeb;
  }

  part def ToCopperleafPublicWeb :> Link {
    doc /* Public web, MCP over HTTPS, from systemiragian on the user's PC to Copperleaf; Bearer credential is the user's own Copperleaf desk key from KeyStore; proposal staging and baseline reads only, no Save (INK-R22, INK-R94, INK-R127). */
    attribute network : CopperleafNetwork = CopperleafNetwork::publicWeb;
    :>> viaHttps = true;
  }
}

package SystemiragianCopperleafNetworkRequirements {
  private import ScalarValues::*;
  private import InkmiragianInterfaces::*;
  private import InkmiragianRequirements::*;
  private import SystemiragianCopperleafNetworkInterfaces::*;
  private import SystemiragianCopperleafNetworkDeploy::*;

  requirement <'INK-R127'> CopperleafPublicWebNetwork : InkReq {
    subject link : ToCopperleafPublicWeb;
    attribute requirementId : String = "INK-R127";
    doc /* systemiragian on the user's PC SHALL reach Copperleaf over the public web, by MCP over HTTPS to the configured Copperleaf desk URL, authenticated with the user's own Copperleaf desk key. */
    doc /* Reason: Owner decision on the open product-line item that left the network from systemiragian to Copperleaf unstated. The HTTPS rule of INK-R22 applies, and Copperleaf writes stay proposals under INK-R94; the user's PC does not join the tailnet to reach Copperleaf. */
    :>> method = InkmiragianInterfaces::VerificationMethod::test;
    :>> verifiedBy = ("VER-92");
    :>> group = "circuit-digest";
  }
}

package SystemiragianCopperleafNetworkVerification {
  private import ScalarValues::*;
  private import SystemiragianCopperleafNetworkInterfaces::*;
  private import SystemiragianCopperleafNetworkRequirements::*;
  private import SystemiragianCopperleafNetworkDeploy::*;

  verification def <'VER-92'> VerifyCopperleafPublicWebNetwork {
    subject link : ToCopperleafPublicWeb;
    objective {
      verify CopperleafPublicWebNetwork;
    }
    doc /* Point the Copperleaf desk link at a mock Copperleaf MCP served over public HTTPS, with no tailnet connection: confirm circuit_digest readBack and proposal staging connect with the user's own Copperleaf desk key as the Bearer credential, and that the key appears in no result, log or error text. Point it at a plain http URL that is not loopback: confirm refusal with insecureUrl and no request sent. */
  }
}

package SystemiragianCopperleafNetworkSystem {
  private import InkmiragianCircuitSystem::*;
  private import SystemiragianCopperleafNetworkInterfaces::*;

  part systemiragianCopperleafNetworkSlice {
    part copperleafCircuitAdapter : CopperleafCircuitAdapter {
      port publicWeb : CopperleafPublicWebPort;
      :>> satisfies = ("INK-R92", "INK-R94", "INK-R95", "INK-R127");
    }
  }
}
