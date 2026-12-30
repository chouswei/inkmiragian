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
    doc /* One line of text: the account service reply verbatim, such as "Sent. Thanks." or the daily limit with its reset time, or a plain not-sent message (INK-R128). */
    attribute text : String;
  }

  action def ReportFeedback {
    doc /* Sends one sentence of feedback about systemiragian; the MCP tool report_feedback and the CLI command systemiragian feedback share this operation (INK-R04, INK-R128, INK-R129). */
    in input : ReportFeedbackInput;
    out reply : ReportFeedbackReply;
  }

  port def FeedbackForwardPort {
    doc /* HTTPS forward of the redacted sentence to the feedback route of a product MCP that holds the account service client credential; the report is stored by the account service (INK-R130, INK-R131). */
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
    doc /* report_feedback SHALL deliver the report to the shared feedback queue of the account service, the store that receives Endleaf and Atelier reports. */
    doc /* Reason: The account service alone filters, stores, caps and answers feedback. Its feedback route accepts only a product server holding that product's client credential, which a package installed on the user's PC must not carry, so systemiragian forwards the sentence over HTTPS to the feedback route of a product MCP, which passes it on to the account service. systemiragian stores no report locally. */
    requirement openRoute {
      doc /* OPEN: which product MCP receives the forward from systemiragian, and how the account service files a report forwarded for systemiragian, are not decided; the account service takes the product from the receiving server's own credential. */
    }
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
    doc /* report_feedback SHALL return the account service reply text unchanged, and when the report cannot be sent SHALL return a plain message saying it was not sent and that nothing was stored. */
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
    doc /* Send a report through a mock receiving route and a mock account service: confirm the sentence arrives over HTTPS at the receiving route and is stored in the account service queue, and that the reply text is returned unchanged, including "Sent. Thanks." and the daily limit reply. Make the route unreachable: confirm a plain not-sent message and no report stored on the user's PC. Confirm the installed package contains no account service client credential. */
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
    doc /* Sends one redacted sentence of feedback about systemiragian to the shared account service queue through a product MCP feedback route (INK-R128 to INK-R132). */
    port forward : FeedbackForwardPort;
    perform action reportFeedback : ReportFeedback;
  }

  part systemiragianFeedbackSlice {
    part feedbackReporter : FeedbackReporter {
      :>> satisfies = ("INK-R128", "INK-R129", "INK-R130", "INK-R131", "INK-R132");
    }
  }
}
