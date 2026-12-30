/*
  systemiragian -- report_feedback MCP tool and matching CLI command.
  Owner decision on public issue 15: add feedback in the same shape as the
  Endleaf and Atelier report_feedback tools, with no keys, tokens or secrets
  in reports.
*/

package SystemiragianFeedbackInterfaces {
  private import ScalarValues::*;

  attribute def ReportFeedbackInput {
    doc /* The only caller field of report_feedback and systemiragian feedback, as on Endleaf and Atelier. Product and account are not caller fields. No type, severity or attachments (INK-R128). */
    attribute sentence : String { doc /* One sentence, at most 280 characters; longer text is cut to 280. */ }
  }

  attribute def ReportFeedbackReply {
    doc /* One line of text: the account service reply verbatim, such as "Sent. Thanks." or the daily limit with its reset time, a plain not-sent message, or a message that the sentence may have been received when sending timed out or the reply could not be read (INK-R128, INK-R132). */
    attribute text : String;
  }

  action def ReportFeedback {
    doc /* Sends one sentence of feedback about systemiragian; the MCP tool report_feedback and the CLI command systemiragian feedback share this operation (INK-R04, INK-R128, INK-R129). */
    in input : ReportFeedbackInput;
    out reply : ReportFeedbackReply;
  }

  port def FeedbackForwardPort {
    doc /* HTTPS forward of the redacted sentence to systemiragian's own feedback server, which forwards it to the account service /feedback/report; the report is stored by the account service (INK-R130, INK-R131). */
    out item sentence : ReportFeedbackInput;
    in item reply : ReportFeedbackReply;
  }
}

package SystemiragianFeedbackRequirements {
  private import ScalarValues::*;
  private import InkmiragianInterfaces::*;
  private import InkmiragianRequirements::*;
  private import SystemiragianFeedbackInterfaces::*;

  requirement <'INK-R128'> ReportFeedbackTool : InkReq {
    subject tool : ReportFeedback;
    attribute requirementId : String = "INK-R128";
    doc /* The systemiragian stdio MCP server SHALL list a tool named report_feedback whose only input is sentence, one non-empty sentence of at most 280 characters with longer text cut to 280, and whose result is one line of text, the same contract as report_feedback on Endleaf and Atelier. */
    doc /* Reason: Owner decision that agents using systemiragian get the same feedback route as the other products. Unknown fields are rejected. An empty or missing sentence is refused with a plain message and nothing is sent. */
    :>> method = InkmiragianInterfaces::VerificationMethod::test;
    :>> verifiedBy = ("VER-93");
    :>> group = "feedback";
  }

  requirement <'INK-R129'> ReportFeedbackCli : InkReq {
    subject tool : ReportFeedback;
    attribute requirementId : String = "INK-R129";
    doc /* The CLI SHALL offer systemiragian feedback with the sentence as its argument or on standard input, giving the same reply and exit behaviour as the report_feedback MCP tool. */
    doc /* Reason: INK-R04 maps every CLI command one to one onto the core operation behind the MCP tool. */
    :>> method = InkmiragianInterfaces::VerificationMethod::test;
    :>> verifiedBy = ("VER-94");
    :>> group = "feedback";
  }

  requirement <'INK-R130'> ReportFeedbackDestination : InkReq {
    subject tool : ReportFeedback;
    attribute requirementId : String = "INK-R130";
    doc /* report_feedback and systemiragian feedback SHALL send the redacted sentence over HTTPS to systemiragian's own feedback server for delivery to the shared feedback queue of the account service. */
    doc /* Reason: Owner decision resolving the feedback route. The account service alone filters, stores, caps and answers feedback, as for Endleaf and Atelier. The package stores no report locally. The server forwards the report (INK-R133), holds the client credential (INK-R134), and the account service files the report under systemiragian (INK-R135). */
    :>> method = InkmiragianInterfaces::VerificationMethod::test;
    :>> verifiedBy = ("VER-95");
    :>> group = "feedback";
  }

  requirement <'INK-R131'> ReportFeedbackNoSecrets : InkReq {
    subject tool : ReportFeedback;
    attribute requirementId : String = "INK-R131";
    doc /* Before sending, report_feedback and systemiragian feedback SHALL replace every key, token, desk ticket, Authorization header value and URL credential found in the sentence with a redaction marker. */
    doc /* Reason: A report never carries keys, tokens or secrets (INK-R16, INK-R17). systemiragian never attaches a stored credential to the report, and never sends request payloads. The account service filters the sentence again before storing it. */
    :>> method = InkmiragianInterfaces::VerificationMethod::test;
    :>> verifiedBy = ("VER-96");
    :>> group = "feedback";
  }

  requirement <'INK-R132'> ReportFeedbackReply : InkReq {
    subject tool : ReportFeedback;
    attribute requirementId : String = "INK-R132";
    doc /* report_feedback SHALL return the account service reply text unchanged, and when the report cannot be sent or is refused SHALL return a plain message saying it was not sent and that nothing was stored. */
    requirement uncertainDelivery {
      doc /* When sending the feedback times out or the reply cannot be read, report_feedback and systemiragian feedback SHALL return one line saying that the sentence may have been received, and SHALL NOT say that nothing was stored. */
      doc /* Reason: The feedback server may have received the sentence even though systemiragian got no readable reply. */
    }
    doc /* Reason: Same reply as Endleaf and Atelier. A reply never contains a key, token or report id. */
    :>> method = InkmiragianInterfaces::VerificationMethod::test;
    :>> verifiedBy = ("VER-95");
    :>> group = "feedback";
  }
}

package SystemiragianFeedbackVerification {
  private import ScalarValues::*;
  private import SystemiragianFeedbackInterfaces::*;
  private import SystemiragianFeedbackRequirements::*;

  verification def <'VER-93'> VerifyReportFeedbackTool {
    subject tool : ReportFeedback;
    objective {
      verify ReportFeedbackTool;
    }
    doc /* Start the stdio MCP server and list tools: confirm report_feedback is listed with sentence as its only input, at most 280 characters, and unknown fields rejected. Call it with a normal sentence, a sentence longer than 280 characters and an empty sentence against a mock feedback route: confirm the long sentence is cut to 280 and the empty one is refused with nothing sent. */
  }

  verification def <'VER-94'> VerifyReportFeedbackCli {
    subject tool : ReportFeedback;
    objective {
      verify ReportFeedbackCli;
    }
    doc /* Run systemiragian feedback with the sentence as an argument and on standard input, and the same sentence through the MCP tool: confirm identical replies and matching exit codes, and that systemiragian --help lists the command. */
  }

  verification def <'VER-95'> VerifyReportFeedbackDestinationAndReply {
    subject tool : ReportFeedback;
    objective {
      verify ReportFeedbackDestination;
      verify ReportFeedbackReply;
    }
    doc /* Send a report through a mock systemiragian feedback server and a mock account service: confirm the sentence arrives over HTTPS at the systemiragian feedback server, is forwarded to /feedback/report and is stored in the account service queue under systemiragian, and that the reply text is returned unchanged, including "Sent. Thanks." and the daily limit reply. Make the route unreachable: confirm a plain not-sent message and no report stored on the user's PC. Make sending time out, and separately make the server return an unreadable reply: confirm a one-line message saying the sentence may have been received, without saying that nothing was stored, and no report stored on the user's PC. Confirm the installed package contains no account service client credential. */
  }

  verification def <'VER-96'> VerifyReportFeedbackNoSecrets {
    subject tool : ReportFeedback;
    objective {
      verify ReportFeedbackNoSecrets;
    }
    doc /* Seed a sentence with each stored credential of the user, known key prefixes, a Bearer header value and a URL credential, then send it through the MCP tool and the CLI: confirm the mock receiving route gets the sentence with each secret replaced by the redaction marker, that no stored credential is attached, and that no secret appears in the reply, logs or error text. */
  }
}

package SystemiragianFeedbackSystem {
  private import InkmiragianSystem::*;
  private import SystemiragianFeedbackInterfaces::*;

  part def FeedbackReporter :> Component {
    doc /* Sends one redacted sentence of feedback about systemiragian to the shared account service queue through systemiragian's own feedback server (INK-R128 to INK-R132). */
    port forward : FeedbackForwardPort;
    perform action reportFeedback : ReportFeedback;
  }

  part systemiragianFeedbackSlice {
    part feedbackReporter : FeedbackReporter {
      :>> satisfies = ("INK-R128", "INK-R129", "INK-R130", "INK-R131", "INK-R132");
    }
  }
}

package SystemiragianFeedbackServer {
  private import ScalarValues::*;
  private import InkmiragianDeploy::*;
  private import SystemiragianFeedbackInterfaces::*;

  port def FeedbackServerReceivePort {
    doc /* HTTPS endpoint of systemiragian's own feedback server. Receives the redacted sentence only from the package (INK-R130, INK-R133). */
    in item sentence : ReportFeedbackInput;
    out item reply : ReportFeedbackReply;
  }

  attribute def AccountFeedbackReport {
    doc /* Request body of POST /feedback/report on the account service. It carries the redacted sentence and the account id verified by the receiving server; no key value and no product field (INK-R133, INK-R136). */
    attribute accountId : String;
    attribute sentence : String;
  }

  port def FeedbackAccountForwardPort {
    doc /* Server-to-server HTTPS POST to /feedback/report on the account service, authenticated with the systemiragian client credential (INK-R133, INK-R134). */
    out item report : AccountFeedbackReport;
    in item reply : ReportFeedbackReply;
    attribute accountPath : String = "/feedback/report";
  }

  part def SystemiragianFeedbackClientCredential {
    doc /* Credential that authenticates the systemiragian feedback server to the account service as the systemiragian product, with client_secret_basic. Only its rules are modelled here; the credential value is held on the feedback server alone (INK-R134). */
    attribute authMethod : String = "client_secret_basic";
    attribute serverSideOnly : Boolean = true;
  }

  part def SystemiragianFeedbackServer :> Node {
    doc /* External dependency: systemiragian's own small feedback server. Building and deploying it happen outside the npm package and need separate approval (INK-R130 to INK-R138). */
    part credential : SystemiragianFeedbackClientCredential;
    port receive : FeedbackServerReceivePort;
    port accountForward : FeedbackAccountForwardPort;
    attribute implementedInPackage : Boolean = false;
    attribute storesReports : Boolean = false;
  }

  part def SystemiragianProductRegistryEntry {
    doc /* External dependency: the product registry of the account service, in the inkmirage-account repository, adds systemiragian after separate approval. The account service maps the feedback server's client credential to this entry (INK-R135). */
    attribute productId : String = "systemiragian";
    attribute implementedHere : Boolean = false;
  }

  part def FeedbackAccountService :> AccountService {
    doc /* External dependency: the account service stores feedback and holds the product registry. */
    part systemiragianEntry : SystemiragianProductRegistryEntry;
  }

  part def ToSystemiragianFeedbackServer :> Link {
    doc /* HTTPS from systemiragian on the user's PC to its own feedback server; carries the redacted sentence (INK-R130). */
  }

  part def ToAccountFeedback :> Link {
    doc /* HTTPS from the systemiragian feedback server directly to the account service /feedback/report (INK-R133). */
  }

  part feedbackServerSlice {
    part toFeedbackServer : ToSystemiragianFeedbackServer;
    part feedbackServer : SystemiragianFeedbackServer;
    part toAccountFeedback : ToAccountFeedback;
    part accountService : FeedbackAccountService;
  }
}

package SystemiragianFeedbackServerRequirements {
  private import ScalarValues::*;
  private import InkmiragianInterfaces::*;
  private import InkmiragianRequirements::*;
  private import SystemiragianFeedbackInterfaces::*;
  private import SystemiragianFeedbackServer::*;

  requirement <'INK-R133'> FeedbackServerForward : InkReq {
    subject server : SystemiragianFeedbackServer;
    attribute requirementId : String = "INK-R133";
    doc /* The systemiragian feedback server SHALL forward each received redacted sentence directly over HTTPS to POST /feedback/report on the account service and return the account service reply to the package. */
    doc /* Reason: systemiragian uses its own server and does not relay feedback through SysMLEdge or another product. The server redacts the sentence again before forwarding it, refuses empty sentences and unknown fields, cuts a sentence longer than 280 characters to 280, and stores no report. Its deployment is an external dependency that needs separate approval. */
    :>> method = InkmiragianInterfaces::VerificationMethod::test;
    :>> verifiedBy = ("VER-97");
    :>> group = "feedback";
  }

  requirement <'INK-R134'> FeedbackServerCredential : InkReq {
    subject server : SystemiragianFeedbackServer;
    attribute requirementId : String = "INK-R134";
    doc /* The systemiragian client credential used to call the account service SHALL be kept only on the systemiragian feedback server. */
    doc /* Reason: It authenticates server-to-server calls with client_secret_basic. It is never included in the npm package, stored on the user's PC, written to the repository, or returned in a reply. */
    :>> method = InkmiragianInterfaces::VerificationMethod::inspection;
    :>> verifiedBy = ("VER-98");
    :>> group = "feedback";
  }

  requirement <'INK-R135'> FeedbackProductRegistry : InkReq {
    subject registryEntry : SystemiragianProductRegistryEntry;
    attribute requirementId : String = "INK-R135";
    doc /* The account service SHALL file every report forwarded by the systemiragian feedback server under the product systemiragian, using the product registry entry that maps the server's client credential to systemiragian. */
    doc /* Reason: The account service takes the product from the calling server's credential, never from the request body. Adding the registry entry is an external dependency in the inkmirage-account repository and needs separate approval. */
    :>> method = InkmiragianInterfaces::VerificationMethod::test;
    :>> verifiedBy = ("VER-99");
    :>> group = "feedback";
  }

  requirement <'INK-R136'> FeedbackServerCallerAuth : InkReq {
    subject server : SystemiragianFeedbackServer;
    attribute requirementId : String = "INK-R136";
    doc /* The systemiragian feedback server SHALL take the account id of a report only from verifying the caller's account credential with the account service, and SHALL refuse a caller whose credential is missing, invalid or revoked without forwarding the report. */
    doc /* Reason: As on Endleaf and Atelier, the product server fills in the account from authentication. The package reads the user's own account credential from KeyStore and sends it only in the Authorization header over HTTPS; it is not part of the report content. If the account cannot be verified, the server forwards nothing. */
    :>> method = InkmiragianInterfaces::VerificationMethod::test;
    :>> verifiedBy = ("VER-100");
    :>> group = "feedback";
  }

  requirement <'INK-R137'> FeedbackRateLimit : InkReq {
    subject server : SystemiragianFeedbackServer;
    attribute requirementId : String = "INK-R137";
    doc /* Reports forwarded by the systemiragian feedback server SHALL be subject to the account service cap per account per UTC day, 20 accepted reports by default, as on Endleaf and Atelier. */
    doc /* Reason: A repeat of the same sentence from that account on the same day is de-duplicated and not counted. At the cap, the account service stores nothing and returns a normal reply saying when the cap resets; the server and the package return that reply unchanged. The server also refuses invalid reports before forwarding them, as INK-R133 states. */
    :>> method = InkmiragianInterfaces::VerificationMethod::test;
    :>> verifiedBy = ("VER-101");
    :>> group = "feedback";
  }

  requirement <'INK-R138'> FeedbackNoSecretLogging : InkReq {
    subject server : SystemiragianFeedbackServer;
    attribute requirementId : String = "INK-R138";
    doc /* The systemiragian feedback server and the systemiragian package SHALL never write a key, token or client credential to a log, reply or error message on the feedback path. */
    doc /* Reason: As on Endleaf and Atelier, the path also never logs or stores the report sentence outside the account service. */
    :>> method = InkmiragianInterfaces::VerificationMethod::test;
    :>> verifiedBy = ("VER-102");
    :>> group = "feedback";
  }
}

package SystemiragianFeedbackServerVerification {
  private import ScalarValues::*;
  private import SystemiragianFeedbackServer::*;
  private import SystemiragianFeedbackServerRequirements::*;

  verification def <'VER-97'> VerifyFeedbackServerForward {
    subject server : SystemiragianFeedbackServer;
    objective { verify FeedbackServerForward; }
    doc /* Send a report from the package to the systemiragian feedback server and a mock account service: confirm one HTTPS POST to /feedback/report with the redacted sentence, no connection to SysMLEdge or another product, and the same reply returned. Send the server an empty sentence, an unknown field and an unredacted test key: confirm the first two are refused and the third is forwarded redacted. Confirm the server stores no report. */
  }

  verification def <'VER-98'> VerifyFeedbackServerCredential {
    subject server : SystemiragianFeedbackServer;
    objective { verify FeedbackServerCredential; }
    doc /* Inspect the packed npm package, the installed files, the files written on the user's PC and the server replies for a test value of the systemiragian client credential: confirm it appears nowhere there. Confirm the mock account service receives that test credential from the server with client_secret_basic. */
  }

  verification def <'VER-99'> VerifyFeedbackProductRegistry {
    subject registryEntry : SystemiragianProductRegistryEntry;
    objective { verify FeedbackProductRegistry; }
    doc /* Register systemiragian in a test account service and forward a report: confirm the stored report has product systemiragian. Submit a product field in the request: confirm refusal. Remove the registry entry: confirm the account service refuses the report. */
  }

  verification def <'VER-100'> VerifyFeedbackServerCallerAuth {
    subject server : SystemiragianFeedbackServer;
    objective { verify FeedbackServerCallerAuth; }
    doc /* Call the feedback server with a valid test account credential: confirm the forwarded account id is the one returned by the account service. Call it with no credential, an invalid credential, a revoked credential, a caller-supplied account id, and with the account service unable to verify the caller: confirm no report is forwarded under an unverified account. */
  }

  verification def <'VER-101'> VerifyFeedbackRateLimit {
    subject server : SystemiragianFeedbackServer;
    objective { verify FeedbackRateLimit; }
    doc /* Send 20 distinct reports for one account on one UTC day, repeat one of them, then send a 21st distinct report: confirm 20 stored reports, the repeat not counted, and the 21st returning the account service's normal daily-limit reply with the reset time. */
  }

  verification def <'VER-102'> VerifyFeedbackNoSecretLogging {
    subject server : SystemiragianFeedbackServer;
    objective { verify FeedbackNoSecretLogging; }
    doc /* Exercise successful, refused, capped and failed feedback requests with test keys, tokens and client credential: confirm none of those values, and no report sentence, appears in the logs of the package or the feedback server, and none of the secrets appears in replies or error messages. */
  }
}
