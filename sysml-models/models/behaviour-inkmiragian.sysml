/*
  inkmiragian -- behaviour, draft 2026-12-18. Four flows as ordered actions.
  Each action names the requirement it serves in its doc.
*/
package InkmiragianBehaviour {
  private import ScalarValues::*;
  private import InkmiragianInterfaces::*;

  action def AuthLoginFlow {
    doc /* INK-R14, R15, R16, R29. inkmirage-account device endpoints merged (#322), not deployed yet. One login, one shared token for all desks. */
    action requestDeviceCode;      /* CLI -> account: device_authorization */
    action showUserCodeAndUrl;     /* CLI prints code and URL; the token never printed */
    action humanApprovesInBrowser; /* human gate: account.inkmirage.xyz */
    action pollTokenEndpoint;      /* slow_down and expired_token handled per RFC 8628 */
    action storeToken;             /* one token per account in the OS keychain; else a 0600 file with one stderr notice; INKMIRAGIAN_KEYCHAIN=keychain refuses noKeychain, =file uses the file with no notice */
    action listEntitledDesks;      /* introspection / entitlement */
    first requestDeviceCode then showUserCodeAndUrl;
    first showUserCodeAndUrl then humanApprovesInBrowser;
    first humanApprovesInBrowser then pollTokenEndpoint;
    first pollTokenEndpoint then storeToken;
    first storeToken then listEntitledDesks;
  }

  action def DeskPullFlow {
    doc /* INK-R08, R09, R13, R20, R21, R31, R33, R37. --all leaves out proposals/. A release pull names the release in the stamp, commit and PR; a sharing ticket file from the export is written to disk after the commit, never staged. Local git and gh only. */
    action checkTree;            /* refuse dirtyTree */
    action checkLocalFile;       /* refuse localEdit when any named file's sha differs from the stamp */
    action readDeskStatus;       /* adapter.status: projectId, rev, sha */
    action decideNoop;           /* in sync -> end, noop true */
    action exportFromDesk;       /* adapter export of the desk; refuse emptyExport */
    action planIfDryRun;         /* dryRun stops here, writes nothing */
    action createBranch;         /* desk-pull/<rev> */
    action writeFileAndStamp;    /* the changed applied files and the stamp */
    action commitAndPush;        /* customer's git */
    action openPullRequest;      /* customer's gh; never merge */
    first checkTree then checkLocalFile;
    first checkLocalFile then readDeskStatus;
    first readDeskStatus then decideNoop;
    first decideNoop then exportFromDesk;
    first exportFromDesk then planIfDryRun;
    first planIfDryRun then createBranch;
    first createBranch then writeFileAndStamp;
    first writeFileAndStamp then commitAndPush;
    first commitAndPush then openPullRequest;
  }

  action def DeskCallRelayFlow {
    doc /* INK-R11, R12, R17, R21, R22, R38, R40. The agent supplies tool and args; the server supplies the credential. For datumleaf, attachCredential is skipped and the allowlist is the 9 public read tools. */
    action resolveDesk;          /* refuse noSuchDesk, adapterStub */
    action checkAllowlist;       /* refuse notReadOnly */
    action attachCredential;     /* internal, never in the reply */
    action callOnlineDesk;       /* https only */
    action redactAndReturn;      /* strip any credential-shaped field */
    first resolveDesk then checkAllowlist;
    first checkAllowlist then attachCredential;
    first attachCredential then callOnlineDesk;
    first callOnlineDesk then redactAndReturn;
  }

  action def StampVerifyCiFlow {
    doc /* INK-R10, R18, R19. No token, no network. */
    action checkoutRepo;
    action runStampVerify;       /* npx inkmiragian stamp verify [files...]; optional release check of the stamp's release line */
    action compareSha256;        /* mismatch -> DRIFT, exit 1 */
    first checkoutRepo then runStampVerify;
    first runStampVerify then compareSha256;
  }
}
