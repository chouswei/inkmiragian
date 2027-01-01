/*
  systemiragian -- rename of the SysteMirage local desk, formerly inkmiragian.
  Where earlier model text uses inkmiragian as the name of the product,
  package, command or server, these requirements define the current name.
*/
package SystemiragianRename {
  private import ScalarValues::*;
  private import InkmiragianInterfaces::*;
  private import InkmiragianRequirements::*;

  part def RenamedLocalDesk {
    doc /* systemiragian is the bridge between the human, the AI agents, the online desks, and the applications in the user's PC. Formerly inkmiragian. The model source remains the SysMLEdge desk inkmiragian. */
    attribute brand : String = "SysteMirage";
    attribute packageName : String = "systemiragian";
    attribute cliName : String = "systemiragian";
    attribute legacyCliName : String = "inkmiragian";
    attribute mcpServerName : String = "systemiragian";
    attribute repository : String = "https://github.com/sysci-labs/systemiragian";
    attribute firstVersion : String = "0.5.0";
    attribute modelDesk : String = "inkmiragian";
  }

  requirement <'INK-R111'> RenamedProduct : InkReq {
    subject client : RenamedLocalDesk;
    attribute requirementId : String = "INK-R111";
    doc /* The SysteMirage local desk, formerly inkmiragian, SHALL be published as the npm package systemiragian from the GitHub repository sysci-labs/systemiragian, with systemiragian 0.5.0 as its first release. */
    doc /* Reason: The brand is written SysteMirage in prose; domains, packages, commands and identifiers are lowercase. Systemiragian 0.5.0 declares repository and bugs URLs under sysci-labs/systemiragian and replaces inkmiragian as the package to install. The existing git tag v0.5.0 marks the earlier unpublished build at 43f1f8a and stays unchanged; the renamed release is tagged systemiragian-v0.5.0. */
    :>> method = InkmiragianInterfaces::VerificationMethod::inspection;
    :>> verifiedBy = ("VER-76");
    :>> group = "rename";
  }

  requirement <'INK-R112'> RenamedCli : InkReq {
    subject client : RenamedLocalDesk;
    attribute requirementId : String = "INK-R112";
    doc /* The primary CLI command SHALL be systemiragian, mapped to the same entry point and commands as the former inkmiragian command. */
    doc /* Reason: CLI help and suggested commands use systemiragian. */
    :>> method = InkmiragianInterfaces::VerificationMethod::test;
    :>> verifiedBy = ("VER-77");
    :>> group = "rename";
  }

  requirement <'INK-R113'> LegacyCliAlias : InkReq {
    subject client : RenamedLocalDesk;
    attribute requirementId : String = "INK-R113";
    doc /* The systemiragian package SHALL install the deprecated CLI alias inkmiragian, which runs the same entry point with the same arguments, standard output and exit codes as systemiragian. */
    doc /* Reason: Existing scripts and MCP client configurations call inkmiragian. Each invocation of the alias prints one deprecation notice on standard error. */
    :>> method = InkmiragianInterfaces::VerificationMethod::test;
    :>> verifiedBy = ("VER-78");
    :>> group = "rename";
  }

  requirement <'INK-R114'> RenamedMcpServer : InkReq {
    subject client : RenamedLocalDesk;
    attribute requirementId : String = "INK-R114";
    doc /* The stdio MCP server and the outgoing MCP clients SHALL identify themselves with the name systemiragian and the same unprefixed tool names as before. */
    doc /* Reason: Tool names remain desks_list, desk_status, desk_diff, desk_pull, stamp_verify, desk_call, schematic_digest, mechanism_digest, circuit_digest and the modelled graph_view. An MCP client chooses the key under which it registers the server; an existing key inkmiragian may remain, and its client-derived tool prefix then stays unchanged. Documented new configurations use the key systemiragian and the command systemiragian mcp. */
    :>> method = InkmiragianInterfaces::VerificationMethod::test;
    :>> verifiedBy = ("VER-79");
    :>> group = "rename";
  }

  requirement <'INK-R115'> RenamedEnvironment : InkReq {
    subject client : RenamedLocalDesk;
    attribute requirementId : String = "INK-R115";
    doc /* systemiragian SHALL read SYSTEMIRAGIAN_CONFIG_DIR, SYSTEMIRAGIAN_KEYCHAIN, SYSTEMIRAGIAN_ATELIER_SESSION, SYSTEMIRAGIAN_FEEDBACK_URL, SYSTEMIRAGIAN_GATEWAY_URL and SYSTEMIRAGIAN_GATEWAY_TOKEN as its configuration environment variables. */
    requirement feedbackUrl {
      doc /* SYSTEMIRAGIAN_FEEDBACK_URL SHALL set the URL of the systemiragian feedback server and SHALL have no default; while it is unset, report_feedback and systemiragian feedback SHALL send nothing. */
      doc /* Reason: The feedback server is a new setting with no former INKMIRAGIAN_ variable. */
    }
    requirement gatewayUrl {
      doc /* SYSTEMIRAGIAN_GATEWAY_URL SHALL set the URL of the shared MemNet gateway and SHALL have no default, including no loopback default. When it and the configured gatewayUrl are both unset or empty, an operation that needs MemNet SHALL refuse with gatewayUrlUnset (INK-R83). */
    }
    requirement gatewayToken {
      doc /* SYSTEMIRAGIAN_GATEWAY_TOKEN SHALL set the credential of the shared MemNet gateway and SHALL have no default. When it and the configured gateway credential are both unset or empty, an operation that needs MemNet SHALL refuse with gatewayCredentialUnset (INK-R83). */
      doc /* Note: SYSTEMIRAGIAN_GATEWAY_TOKEN is a secret. systemiragian SHALL never log it and SHALL redact it from every tool result, CLI output, log and error, whether the token appears literally, JSON-escaped or URL-encoded, under the credential redaction rules of INK-R16, INK-R17 and INK-R142; report_feedback SHALL also redact it under INK-R131. */
    }
    doc /* Reason: SYSTEMIRAGIAN_CONFIG_DIR, SYSTEMIRAGIAN_KEYCHAIN and SYSTEMIRAGIAN_ATELIER_SESSION replace the corresponding INKMIRAGIAN_ variables with the same values and meanings. SYSTEMIRAGIAN_KEYCHAIN keeps every security rule of INK-R16, including refusing with noKeychain when keychain mode has no usable keychain. */
    :>> method = InkmiragianInterfaces::VerificationMethod::test;
    :>> verifiedBy = ("VER-80");
    :>> group = "rename";
  }

  requirement <'INK-R116'> LegacyEnvironmentFallback : InkReq {
    subject client : RenamedLocalDesk;
    attribute requirementId : String = "INK-R116";
    doc /* For each of SYSTEMIRAGIAN_CONFIG_DIR, SYSTEMIRAGIAN_KEYCHAIN and SYSTEMIRAGIAN_ATELIER_SESSION, systemiragian SHALL use the corresponding INKMIRAGIAN_ variable with one warning on standard error when the new SYSTEMIRAGIAN_ variable is unset or empty. */
    doc /* Reason: A non-empty new variable takes precedence; an invalid non-empty new value is refused and does not fall back. The warning names the variables and never prints their values. INK-R115 lists six SYSTEMIRAGIAN_ variables; SYSTEMIRAGIAN_FEEDBACK_URL, SYSTEMIRAGIAN_GATEWAY_URL and SYSTEMIRAGIAN_GATEWAY_TOKEN have no former INKMIRAGIAN_ variable and no fallback. */
    :>> method = InkmiragianInterfaces::VerificationMethod::test;
    :>> verifiedBy = ("VER-81");
    :>> group = "rename";
  }

  requirement <'INK-R117'> RenamedConfigDirectory : InkReq {
    subject client : RenamedLocalDesk;
    attribute requirementId : String = "INK-R117";
    doc /* With no configuration directory environment variable, systemiragian SHALL use the directory systemiragian under XDG_CONFIG_HOME, or under the user's ~/.config when XDG_CONFIG_HOME is unset or empty. */
    doc /* Reason: The directory stays 0700 and its fallback secret files stay 0600. An explicit configuration directory from either environment variable names the only directory used. */
    :>> method = InkmiragianInterfaces::VerificationMethod::test;
    :>> verifiedBy = ("VER-82");
    :>> group = "rename";
  }

  requirement <'INK-R118'> LegacyConfigFallback : InkReq {
    subject client : RenamedLocalDesk;
    attribute requirementId : String = "INK-R118";
    doc /* When no configuration directory is set by the environment and the new directory does not exist, systemiragian SHALL use an existing legacy inkmiragian directory in the same configuration base for both reads and writes, with one warning on standard error. */
    doc /* Reason: Using one directory avoids splitting profiles, refreshed credentials and logout state. When both directories exist, only the new directory is used. The client does not move or delete the legacy directory because of the rename. */
    :>> method = InkmiragianInterfaces::VerificationMethod::test;
    :>> verifiedBy = ("VER-83");
    :>> group = "rename";
  }

  requirement <'INK-R119'> CredentialNamespace : InkReq {
    subject client : RenamedLocalDesk;
    attribute requirementId : String = "INK-R119";
    doc /* systemiragian SHALL store credentials in the OS keychain under the service name systemiragian on Linux and macOS and the target prefix systemiragian: on Windows. */
    doc /* Reason: These replace service inkmiragian and prefix inkmiragian:. INK-R16 and INK-R17 continue to govern credential storage and access. */
    :>> method = InkmiragianInterfaces::VerificationMethod::test;
    :>> verifiedBy = ("VER-84");
    :>> group = "rename";
  }

  requirement <'INK-R120'> LegacyCredentialFallback : InkReq {
    subject client : RenamedLocalDesk;
    attribute requirementId : String = "INK-R120";
    doc /* When the new keychain entry is absent, systemiragian SHALL read the corresponding legacy inkmiragian keychain entry with one warning on standard error, and deleting a credential SHALL remove that credential from both the new and the legacy keychain entries. */
    doc /* Reason: Existing users stay signed in, and logout cannot allow an old credential to reappear. File fallback credentials belong to the single configuration directory selected by INK-R117 or INK-R118. A keychain error other than a missing entry is reported and does not silently switch storage. */
    :>> method = InkmiragianInterfaces::VerificationMethod::test;
    :>> verifiedBy = ("VER-85");
    :>> group = "rename";
  }

  requirement <'INK-R121'> LegacyNpmPackage : InkReq {
    subject client : RenamedLocalDesk;
    attribute requirementId : String = "INK-R121";
    doc /* After systemiragian 0.5.0 is published, the final inkmiragian npm package SHALL be version 0.5.0, depend on exactly systemiragian 0.5.0, and forward its inkmiragian command to systemiragian while preserving arguments, standard input, standard output and exit codes. */
    doc /* Reason: The stub also forwards every public module export, if any. Both that command and npm deprecate on every inkmiragian version tell users to install systemiragian. The stub exposes only the inkmiragian command. Users installing the new package globally remove the old global package first because both packages provide inkmiragian. */
    :>> method = InkmiragianInterfaces::VerificationMethod::test;
    :>> verifiedBy = ("VER-86");
    :>> group = "rename";
  }

  requirement <'INK-R122'> StableDeskIdentity : InkReq {
    subject client : RenamedLocalDesk;
    attribute requirementId : String = "INK-R122";
    doc /* The rename SHALL retain the SysMLEdge desk id inkmiragian as the model source, together with the sysml-models/ layout, the sysml-models/.desk-rev stamp format, and all existing INK-R and VER ids. */
    doc /* Reason: Keeping the desk preserves its history, access tickets, local links and existing stamps. Existing SysML package, part and file names beginning with Inkmiragian or inkmiragian also remain stable internal identifiers; they denote the renamed product. New model files may use the systemiragian prefix. */
    :>> method = InkmiragianInterfaces::VerificationMethod::inspection;
    :>> verifiedBy = ("VER-87");
    :>> group = "rename";
  }

  requirement <'INK-R123'> StableServiceContracts : InkReq {
    subject client : RenamedLocalDesk;
    attribute requirementId : String = "INK-R123";
    doc /* systemiragian SHALL retain the account client id inkmiragian, the Atelier request identity botName inkmiragian, the JSON view format identifier inkmiragian-graph-view/1, and the existing inkmirage.xyz service hosts until a separate change replaces them. */
    doc /* Reason: The account service recognises the existing client id, and changing stored or exchanged identifiers would break existing sign-ins and readers. Product hosts on inkmirage.xyz remain in use for now; systemirage.xyz is the brand domain. */
    :>> method = InkmiragianInterfaces::VerificationMethod::test;
    :>> verifiedBy = ("VER-88");
    :>> group = "rename";
  }

  requirement <'INK-R124'> RenamedVisibleText : InkReq {
    subject client : RenamedLocalDesk;
    attribute requirementId : String = "INK-R124";
    doc /* The README, current documentation, package description, CLI help, any CLI banner, MCP server title and instructions if present, MCP tool descriptions, and the titles and headers of the local Atelier graph, Atelier score and graph view pages SHALL use SysteMirage for the brand and systemiragian for the command and tool. */
    doc /* Reason: The only prose spelling of the new brand is SysteMirage. Atelier keeps its product name. Former names may remain where they identify the retained desk, a stable contract, a documented compatibility alias, or historical release notes. */
    :>> method = InkmiragianInterfaces::VerificationMethod::inspection;
    :>> verifiedBy = ("VER-89");
    :>> group = "rename";
  }

  requirement <'INK-R125'> DeprecationNoticeChannel : InkReq {
    subject client : RenamedLocalDesk;
    attribute requirementId : String = "INK-R125";
    doc /* systemiragian SHALL write every rename and deprecation notice only to standard error, at most once per process for each legacy interface, without credential values. */
    doc /* Reason: MCP and JSON output use standard output and must remain parseable. */
    :>> method = InkmiragianInterfaces::VerificationMethod::test;
    :>> verifiedBy = ("VER-90");
    :>> group = "rename";
  }

  requirement <'INK-R126'> DeprecationDuration : InkReq {
    subject client : RenamedLocalDesk;
    attribute requirementId : String = "INK-R126";
    doc /* The 0.x releases of systemiragian SHALL retain the legacy CLI alias, environment variable fallbacks, configuration directory fallback and credential fallbacks through every release before 1.0.0. */
    doc /* Reason: Removing any of them requires a separate saved model change. The final inkmiragian npm stub remains deprecated and is not unpublished. */
    :>> method = InkmiragianInterfaces::VerificationMethod::inspection;
    :>> verifiedBy = ("VER-91");
    :>> group = "rename";
  }

}

package SystemiragianRenameVerification {
  private import SystemiragianRename::*;

  verification def <'VER-76'> VerifyRenamedProduct {
    subject client : RenamedLocalDesk;
    objective {
      verify RenamedProduct;
    }
    doc /* Pack systemiragian and inspect package.json and package-lock.json for name systemiragian, version 0.5.0, the SysteMirage description and repository metadata under sysci-labs/systemiragian. */
  }

  verification def <'VER-77'> VerifyRenamedCli {
    subject client : RenamedLocalDesk;
    objective {
      verify RenamedCli;
    }
    doc /* Install the packed package into a clean prefix; run systemiragian --help and confirm it prints the systemiragian usage and exits 0. */
  }

  verification def <'VER-78'> VerifyLegacyCliAlias {
    subject client : RenamedLocalDesk;
    objective {
      verify LegacyCliAlias;
    }
    doc /* Run both commands with help, version and an invalid command; compare standard output and exit codes, and confirm the alias adds one deprecation notice on standard error. */
  }

  verification def <'VER-79'> VerifyRenamedMcpServer {
    subject client : RenamedLocalDesk;
    objective {
      verify RenamedMcpServer;
    }
    doc /* Start the MCP server through both commands; confirm the reported server name is systemiragian and the tool list and annotations match the previous release. Confirm a client configuration that keeps the key inkmiragian connects. */
  }

  verification def <'VER-80'> VerifyRenamedEnvironment {
    subject client : RenamedLocalDesk;
    objective {
      verify RenamedEnvironment;
    }
    doc /* Set each new environment variable and confirm that it selects the configuration directory, the keychain mode and the Atelier session; confirm an invalid SYSTEMIRAGIAN_KEYCHAIN value is refused. Set SYSTEMIRAGIAN_FEEDBACK_URL and confirm feedback goes to that URL; unset it and confirm no feedback is sent and no default is used. Set SYSTEMIRAGIAN_GATEWAY_URL and SYSTEMIRAGIAN_GATEWAY_TOKEN and confirm a MemNet operation reaches that shared gateway with that token; unset each one with no configured value and confirm gatewayUrlUnset or gatewayCredentialUnset, with no default and no connection. Have the mock gateway echo a test token literally, JSON-escaped and URL-encoded in results and errors: confirm the token is redacted from tool results, CLI output, logs, errors and feedback. */
  }

  verification def <'VER-81'> VerifyLegacyEnvironmentFallback {
    subject client : RenamedLocalDesk;
    objective {
      verify LegacyEnvironmentFallback;
    }
    doc /* For each variable, test old only, new only, both set to different values, new empty, and new invalid; confirm precedence, warnings and refusal, and confirm no value appears in the warning. */
  }

  verification def <'VER-82'> VerifyRenamedConfigDirectory {
    subject client : RenamedLocalDesk;
    objective {
      verify RenamedConfigDirectory;
    }
    doc /* Run with an empty home and confirm configuration is created under systemiragian with the existing permissions; repeat with XDG_CONFIG_HOME and explicit directory overrides. */
  }

  verification def <'VER-83'> VerifyLegacyConfigFallback {
    subject client : RenamedLocalDesk;
    objective {
      verify LegacyConfigFallback;
    }
    doc /* Test legacy directory only, new directory only, both, and neither; confirm the selected directory for login status, refresh and logout, and confirm both directories remain separate. */
  }

  verification def <'VER-84'> VerifyCredentialNamespace {
    subject client : RenamedLocalDesk;
    objective {
      verify CredentialNamespace;
    }
    doc /* Store a test credential with each keychain adapter against a stub and confirm the new service or prefix is written. */
  }

  verification def <'VER-85'> VerifyLegacyCredentialFallback {
    subject client : RenamedLocalDesk;
    objective {
      verify LegacyCredentialFallback;
    }
    doc /* With each adapter stub, read a legacy-only credential, write a replacement, read the replacement, delete it and confirm neither entry remains readable. */
  }

  verification def <'VER-86'> VerifyLegacyNpmPackage {
    subject client : RenamedLocalDesk;
    objective {
      verify LegacyNpmPackage;
    }
    doc /* Install both packed packages in separate clean prefixes; run the stub through npx-style invocation with standard input and compare output and exit codes with systemiragian. Inspect the stub metadata and deprecation message. */
  }

  verification def <'VER-87'> VerifyStableDeskIdentity {
    subject client : RenamedLocalDesk;
    objective {
      verify StableDeskIdentity;
    }
    doc /* Verify existing stamps and pull the desk inkmiragian with the renamed command; compare the requirement and verification id sets before and after the rename. */
  }

  verification def <'VER-88'> VerifyStableServiceContracts {
    subject client : RenamedLocalDesk;
    objective {
      verify StableServiceContracts;
    }
    doc /* Run sign-in, refresh and Atelier view against stubs and confirm the existing client id, request identity and hosts; confirm emitted JSON keeps the format identifier. */
  }

  verification def <'VER-89'> VerifyRenamedVisibleText {
    subject client : RenamedLocalDesk;
    objective {
      verify RenamedVisibleText;
    }
    doc /* Inspect the README, AGENTS.md, docs/, package metadata, CLI help, MCP initialization and tool descriptions, and rendered local pages. Confirm the brand spelling is exactly SysteMirage and every remaining former name is a retained identifier or a documented compatibility or historical reference. */
  }

  verification def <'VER-90'> VerifyDeprecationNoticeChannel {
    subject client : RenamedLocalDesk;
    objective {
      verify DeprecationNoticeChannel;
    }
    doc /* Start MCP through the alias with legacy environment variables, directory and credentials; confirm standard output contains only MCP messages and each notice occurs once on standard error. */
  }

  verification def <'VER-91'> VerifyDeprecationDuration {
    subject client : RenamedLocalDesk;
    objective {
      verify DeprecationDuration;
    }
    doc /* Inspect the release notes and rerun VER-78, VER-81, VER-83 and VER-85 for each release before 1.0.0. */
  }

}
