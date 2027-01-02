/*
  inkmiragian -- verification cases, draft 2026-12-18.
  VER-02..VER-15 are the exam G cases (sandbox /workspace/inkmirage-sandbox, mock MemNet,
  throwaway keys, throwaway repo, local bare remote). Evidence goes to evidence/G.txt (INK-R35).
  Blocker: the sandbox has no loopback SysMLEdge MCP face and no account device-auth stub yet.
*/
package InkmiragianVerification {
  private import ScalarValues::*;
  private import InkmiragianInterfaces::*;

  part def VerificationCase {
    attribute id : String;
    attribute exam : Boolean;       /* part of exam G */
    attribute steps : String;
    attribute covers : String[1..*];
  }

  part verifications {
    part ver01 : VerificationCase { :>> id = "VER-01"; :>> exam = false; :>> covers = ("INK-R01","INK-R12","INK-R25","INK-R34","INK-R36");
      :>> steps = "Inspect: eleven tools only (including schematic_digest, INK-R48, mechanism_digest, INK-R78, circuit_digest, INK-R86, graph_view, INK-R101, and report_feedback, INK-R128), no desk_propose, GUI placeholder read-only, Rust implementation shipped as one self-contained binary per operating system (INK-R34), every code file cites an INK-R id. Confirm that no tool or CLI command saves, commits or merges on any online desk; the only online desk writes are staging proposals as INK-R84, INK-R85, INK-R94, INK-R139, INK-R140 and INK-R145 allow and, in the Rust build, digest writes into the owning desk's working graph as INK-R148 allows, under the user's own desk key; every change to the desk record remains a human-gated Save on the desk (INK-R12)."; }
    part ver02 : VerificationCase { :>> id = "VER-02"; :>> exam = true; :>> covers = ("INK-R14","INK-R15","INK-R16","INK-R29", "INK-R35");
      :>> steps = "Against a stub account: login shows code and URL and blocks until approval; status, switch, refresh, logout (revoke seen server side, local copy gone); --with-token via stdin."; }
    part ver03 : VerificationCase { :>> id = "VER-03"; :>> exam = true; :>> covers = ("INK-R02","INK-R05","INK-R06","INK-R07","INK-R08","INK-R23","INK-R28","INK-R38", "INK-R35");
      :>> steps = "MCP client over stdio: desks_list, desk_status, desk_diff, desk_pull of several files, and --all (which leaves out proposals/), on an unstamped repo gives branch, commit of exactly the changed applied files and the stamp, PR step; tool annotations checked, including desk_pull as mutating and schematic_digest, mechanism_digest and circuit_digest as mutating only when dryRun is false. desk_call checks the allowlist before connecting and retries temporarily_unavailable with backoff."; }
    part ver04 : VerificationCase { :>> id = "VER-04"; :>> exam = true; :>> covers = ("INK-R02", "INK-R35");
      :>> steps = "Install into a clean prefix as a customer would; stdio server starts and opens no port."; }
    part ver05 : VerificationCase { :>> id = "VER-05"; :>> exam = true; :>> covers = ("INK-R04","INK-R26", "INK-R35");
      :>> steps = "Repeat VER-03 calls through the CLI; results match; exit codes 0, 1, 2."; }
    part ver06 : VerificationCase { :>> id = "VER-06"; :>> exam = true; :>> covers = ("INK-R08","INK-R13", "INK-R35");
      :>> steps = "Pull opens PR on branch desk-pull/<rev>; no merge, no push to default branch, no force."; }
    part ver07 : VerificationCase { :>> id = "VER-07"; :>> exam = true; :>> covers = ("INK-R06","INK-R08","INK-R18","INK-R33","INK-R37", "INK-R35");
      :>> steps = "Pull again is a no-op. Change the desk: status drifted, pull opens a new PR. Stamp has projectId, rev, desk, stampVersion 2 and a file line per applied file (and release when pulled so). A release pull names the release in stamp, commit and PR; a sharing ticket file from the export is on disk but not in the commit."; }
    part ver08 : VerificationCase { :>> id = "VER-08"; :>> exam = true; :>> covers = ("INK-R09","INK-R10", "INK-R35");
      :>> steps = "Tamper the applied file: stamp_verify fails (DRIFT). Local edit and dirty tree make desk_pull refuse; nothing written."; }
    part ver09 : VerificationCase { :>> id = "VER-09"; :>> exam = true; :>> covers = ("INK-R11","INK-R12","INK-R23", "INK-R35");
      :>> steps = "desk_call: allowlisted read passes; a mutating or unknown call is refused notReadOnly; no desk_propose listed; mechanism_digest against an online desk stub stages a proposal for a desk-record change using the user's own desk key (INK-R84, INK-R85); in the Rust build its non-dry digest is written straight into the owning desk's working graph (INK-R148), and it performs no other online desk write; the desk record remains unchanged until a human saves the proposal on the desk (INK-R12)."; }
    part ver10 : VerificationCase { :>> id = "VER-10"; :>> exam = true; :>> covers = ("INK-R16","INK-R22","INK-R30", "INK-R35");
      :>> steps = "Secrets in the OS keychain; no usable keychain falls back to a token file mode 0600 in dir 0700 with one stderr notice; INKMIRAGIAN_KEYCHAIN=keychain refuses noKeychain, and =file uses the file with no notice; plain http to a non-loopback host refused; legacy key via --with-token works."; }
    part ver11 : VerificationCase { :>> id = "VER-11"; :>> exam = false; :>> covers = ("INK-R10","INK-R18","INK-R19");
      :>> steps = "CI-style run of stamp verify with network blocked and no token: ok on match, exit 1 on drift."; }
    part ver12 : VerificationCase { :>> id = "VER-12"; :>> exam = true; :>> covers = ("INK-R03","INK-R32","INK-R43", "INK-R35");
      :>> steps = "mcp and non-view CLI open no listening socket (ss shows none); atelier view binds 127.0.0.1 only (never 0.0.0.0 or remote); HTTP MCP (INK-R03) is later."; }
    part ver13 : VerificationCase { :>> id = "VER-13"; :>> exam = true; :>> covers = ("INK-R20","INK-R21","INK-R32", "INK-R35");
      :>> steps = "Sandbox desk logs hold no repo URL, branch, commit or git credential; only account and desk hosts contacted."; }
    part ver14 : VerificationCase { :>> id = "VER-14"; :>> exam = true; :>> covers = ("INK-R05","INK-R17", "INK-R35");
      :>> steps = "Grep all MCP replies, CLI output and logs for the throwaway token and key: zero hits; no tool schema has a token field."; }
    part ver15 : VerificationCase { :>> id = "VER-15"; :>> exam = true; :>> covers = ("INK-R24","INK-R27","INK-R31", "INK-R35");
      :>> steps = "Rejected token and empty export refuse with codes and write nothing; in the Node release the Endleaf and Copperleaf adapters refuse adapterStub; in the Rust build they refuse with endleafExportUnavailable or copperleafFaceUnavailable where the face does not provide the operation (INK-R24)."; }
    part ver16 : VerificationCase { :>> id = "VER-16"; :>> exam = false; :>> covers = ("INK-R39","INK-R40");
      :>> steps = "Against a loopback Datumleaf stub: desk call datumleaf with each of the 13 read tools (including neighbors, traverse, path and guide) passes with no Authorization header; prepare_write, submit_write and an unknown tool refuse notReadOnly before connecting; desk status, diff and pull on datumleaf refuse and write nothing. Not yet in exam G."; }
    part ver17 : VerificationCase { :>> id = "VER-17"; :>> exam = false; :>> covers = ("INK-R41");
      :>> steps = "Run --help, -h and help at the top level and after mcp, auth, each auth subcommand, desk, each desk subcommand, stamp and stamp verify: usage on stdout, exit 0. No command still exits 2. Not yet in exam G."; }
    part ver18 : VerificationCase { :>> id = "VER-18"; :>> exam = false; :>> covers = ("INK-R42");
      :>> steps = "Against a loopback Datumleaf stub returning a plain-text or JSON argument error (e.g. get_history with part instead of spec_id): desk call datumleaf returns invalidArguments carrying the stub's argument error text instead of unreadable reply, with credentials redacted. Not yet in exam G."; }
    part ver19 : VerificationCase { :>> id = "VER-19"; :>> exam = false; :>> covers = ("INK-R43","INK-R46");
      :>> steps = "Against loopback Atelier, SysMLEdge and Datumleaf stubs: inkmiragian atelier view binds 127.0.0.1 only, rejects non-GET requests, calls only Atelier changes and read, desk_status and resolve_part/get_history, reads the Atelier key from KeyStore and read-only UserTicket from KeyStore or stdin, and leaks zero credentials in HTML, JSON or logs. Not yet in exam G."; }
    part ver20 : VerificationCase { :>> id = "VER-20"; :>> exam = false; :>> covers = ("INK-R44","INK-R45","INK-R47");
      :>> steps = "With fixture Atelier rows referencing a moved desk rev, a proposal and a moved Datumleaf partId@atSeq: atelier view builds atelierRow, deskRev, proposal and datumleafPart nodes with edges, flags moved desk rev and part seq as stale=true with currentRef, and exposes no write controls (v1 single-session read-only). Not yet in exam G."; }
    part ver21 : VerificationCase { :>> id = "VER-21"; :>> exam = false; :>> covers = ("INK-R48","INK-R58", "INK-R50", "INK-R52", "INK-R53", "INK-R54");
      :>> steps = "Dry-run schematic_digest on the synthetic two-sheet fixture: the MCP server lists eleven tools including schematic_digest, mechanism_digest, circuit_digest, graph_view and report_feedback; after Rust schematic parity, the result equals the recorded result of the schematic-digest package library call on the same input; a non-XML file returns the same refusal; no connection to MemNet is made. Before that parity the Rust build refuses with notYetPorted (VER-115). Inspect the repo and package for synthetic fixtures only."; }
    part ver22 : VerificationCase { :>> id = "VER-22"; :>> exam = false; :>> covers = ("INK-R48","INK-R49","INK-R51");
      :>> steps = "After Rust schematic parity, with dryRun false, schematic_digest writes only through the Copperleaf desk adapter and returns the same result as the recorded schematic-digest package result, including write counts on a re-import; refusals match the recorded package refusals; no session id in output or logs. Verify write, re-import and prune behaviour against a mock Copperleaf public face through the Copperleaf adapter: confirm the schematic digest is written straight into Copperleaf's working graph, creates no proposal, needs no Save and leaves the desk record unchanged; with Copperleaf unavailable, confirm copperleafFaceUnavailable and no write."; }
    part ver23 : VerificationCase { :>> id = "VER-23"; :>> exam = false; :>> covers = ("INK-R55");
      :>> steps = "After Rust schematic parity, a write through the Copperleaf desk adapter returns the same result as the schematic-digest package including rowCap, and a graph over the actual cap returns the same refusal graphExceedsCap."; }
    part ver24 : VerificationCase { :>> id = "VER-24"; :>> exam = false; :>> covers = ("INK-R56");
      :>> steps = "inkmiragian --help lists no memnet command; after Rust schematic parity, a write while the Copperleaf face is unavailable returns copperleafFaceUnavailable and writes nothing; a write that Copperleaf reports as failing because MemNet is unreachable returns memnetUnavailable; no process starts a MemNet engine."; }
    part ver25 : VerificationCase { :>> id = "VER-25"; :>> exam = false; :>> covers = ("INK-R57","INK-R51");
      :>> steps = "Two writes of the same fixture with no session return the same counts, because the Rust schematic reader reuses the stored session in the existing session state format; an explicit session is passed to Copperleaf through the Copperleaf adapter; no result or log contains a session id."; }
    part ver26 : VerificationCase { :>> id = "VER-26"; :>> exam = false; :>> covers = ("INK-R58");
      :>> steps = "Inspect the Rust build: it does not depend on the schematic-digest npm package and never spawns Node. After Rust schematic parity, schematic_digest and systemiragian schematic digest use the Rust schematic reader; input and result schemas match the Node release except for the desk-only MemNet exception of INK-R142; the Rust build contains no MemNet serve control code."; }
    part ver27 : VerificationCase { :>> id = "VER-27"; :>> exam = false; :>> covers = ("INK-R59","INK-R60","INK-R61","INK-R64");
      :>> steps = "Load a made-up fixture session holding one symphony (three movements from M0, six parts, one named boundary, test-gate, review, digest, progress and close rows), one solo job and one task row whose movement is missing: score mode rebuilds the symphony from its rows, shows movements as measures in order from M0, one staff per role and per part, note states, depends-on links, test-gate marks and digest acceptance, lists the owner-gated items on the Needs you line, and shows the malformed row as unplaced without adding a movement. Not yet in exam G."; }
    part ver28 : VerificationCase { :>> id = "VER-28"; :>> exam = false; :>> covers = ("INK-R60");
      :>> steps = "In the made-up fixture, one part has a blocker row, then an escalate row, then a later done row that replaces the blocker: the note shows the blocker, then the escalate, then done after the resume, in row order. Not yet in exam G."; }
    part ver29 : VerificationCase { :>> id = "VER-29"; :>> exam = false; :>> covers = ("INK-R60");
      :>> steps = "In the made-up fixture, a named boundary holds two consumer parts: before its boundary review passes both consumers are marked held and the boundary shows no pass; after a passing boundary review the held marks are gone and the boundary shows pass. Not yet in exam G."; }
    part ver30 : VerificationCase { :>> id = "VER-30"; :>> exam = false; :>> covers = ("INK-R60");
      :>> steps = "In the made-up fixture, a solo job with ask, task and done rows appears as one compact line and not as a multi-staff score. Not yet in exam G."; }
    part ver31 : VerificationCase { :>> id = "VER-31"; :>> exam = false; :>> covers = ("INK-R62");
      :>> steps = "Open score mode at a 390 by 844 viewport: the score is drawn as stacked systems, movement jump chips are shown, choosing a chip moves to that movement, and note labels stay readable; at 1440 by 900 the score reads left to right. Not yet in exam G."; }
    part ver33 : VerificationCase { :>> id = "VER-33"; :>> exam = false; :>> covers = ("INK-R59","INK-R60");
      :>> steps = "In the made-up fixture, add move rows, a steer row, a replan row, a handoff row, a stop row and a row of a kind score mode does not read: each move row shows as a mark on its part's note, the steer, replan, handoff and stop rows show as marks, the replan shows at the movement and parts it names, and the unknown kind shows as unplaced with its kind. Not yet in exam G."; }
    part ver34 : VerificationCase { :>> id = "VER-34"; :>> exam = false; :>> covers = ("INK-R60");
      :>> steps = "In the made-up fixture, set the progress row's done and blocked counts to match the latest done and blocker rows per part: no mismatch is flagged. Then change the progress row so its blocked count differs: both counts are shown and the mismatch is flagged. The now marker and the counts come from the progress row. Not yet in exam G."; }
    part ver35 : VerificationCase { :>> id = "VER-35"; :>> exam = false; :>> covers = ("INK-R60","INK-R64");
      :>> steps = "In the made-up fixture, the latest progress row names movement 1 of 3 as current: a part in movement 1 with no done or blocker row shows playing, labelled as inferred from the current movement; after a done row for that part, its note shows done; a part in movement 2 shows waiting; a part in movement 0 with no done, blocker or escalate row shows waiting; a move row on a part does not change its state. Then remove every progress row: no note shows playing. Not yet in exam G."; }
    part ver32 : VerificationCase { :>> id = "VER-32"; :>> exam = false; :>> covers = ("INK-R63","INK-R65");
      :>> steps = "Against loopback stubs: the page refreshes by periodic GET requests only, opens no push channel, binds 127.0.0.1 only, rejects non-GET requests, calls only the read tools of INK-R46 (changes and read), writes nothing to Atelier, desks or the repo, and leaks zero credentials (key or UserTicket) in HTML, JSON or logs; the view reads one session. Not yet in exam G."; }
    part ver36 : VerificationCase { :>> id = "VER-36"; :>> exam = false; :>> covers = ("INK-R46");
      :>> steps = "Against a loopback Atelier stub that refuses any non-shared call missing a UserTicket with denied (no_ticket): a ticketless call is refused cleanly; supplying a read-only UserTicket via KeyStore or stdin succeeds and sends the ticket on every Atelier call; argv, URL, HTML, JSON, error messages and logs contain zero occurrences of the key, ticket or any atb_/ato_/atc_/atk_ credential shape. Not yet in exam G."; }
    part ver37 : VerificationCase { :>> id = "VER-37"; :>> exam = false; :>> covers = ("INK-R66");
      :>> steps = "Against a loopback Atelier stub with over 100 rows across multiple changes pages (more=true, next cursor): graph view pages changes with limit 100 until more is false, loads every non-tombstoned row without calling search, and sets partial=false; when a safety cap stops paging early, AtelierGraphSnapshot sets partial=true with partialReason shown in the UI. Not yet in exam G."; }
    part ver38 : VerificationCase { :>> id = "VER-38"; :>> exam = false; :>> covers = ("INK-R67","INK-R63");
      :>> steps = "Against a loopback Atelier stub: after initial load at rev R1, the next refresh calls changes with since=R1 and makes zero read calls when nothing changed; after one row is updated and one row is added at R2, the next refresh calls changes with since=R1 and calls read only for those two handles; while the browser tab is hidden, no periodic GET poll fires until visibility returns. Not yet in exam G."; }
    part ver39 : VerificationCase { :>> id = "VER-39"; :>> exam = false; :>> covers = ("INK-R68");
      :>> steps = "Against a loopback Atelier stub returning each refusal code (denied, access_ended, ticket_expired, rate_limited, unavailable, handle_invalid, too_large) with reason and nextAction: denied, access_ended and ticket_expired stop polling and show code and nextAction; rate_limited and unavailable back off polling and show code and nextAction; handle_invalid triggers one changes re-list and succeeds with the fresh handle (or surfaces code and nextAction if it persists); too_large surfaces code and nextAction; no credential appears in the rendered refusal. Not yet in exam G."; }
    part ver40 : VerificationCase { :>> id = "VER-40"; :>> exam = false; :>> covers = ("INK-R69","INK-R44");
      :>> steps = "Against a loopback Atelier stub whose changes stream includes a row with op tombstoned and whose read response returns links on live rows: graph view and score mode omit the tombstoned row (and evict a previously cached row when a later delta marks it op tombstoned), graph view builds atelierLink edges from read links, and zero traverse calls are made. Not yet in exam G."; }
    part ver41 : VerificationCase { :>> id = "VER-41"; :>> exam = false; :>> covers = ("INK-R70");
      :>> steps = "Load the example symphony fixture in /score: every rendered note, mark and Needs-you item shows one concise line (<= 100 chars) with no raw pipe-delimited key:value boilerplate or repeated symphony/kind prefix, and hovering or tapping/clicking reveals the full raw Atelier row text. Not yet in exam G."; }
    part ver42 : VerificationCase { :>> id = "VER-42"; :>> exam = false; :>> covers = ("INK-R71","INK-R72","INK-R60");
      :>> steps = "Load a 3-movement symphony (M0, M1, M2) with progress at M1 and a close row marked PR pending / ready to merge: the header reads Movement 2 of 3 (n=3, never of 2), both the header and End column show awaiting merge (not closed), and the symphony appears in Needs you. Replace the close row with a merged/closed outcome: header and End column show closed and Needs you no longer lists pendingClose. Remove the close row: neither closed nor awaiting merge is shown. Not yet in exam G."; }
    part ver43 : VerificationCase { :>> id = "VER-43"; :>> exam = false; :>> covers = ("INK-R73","INK-R62");
      :>> steps = "Render /score in a headless browser at 1440x900 and 390x844 on the 3-movement fixture: at both sizes document.documentElement.scrollWidth <= document.documentElement.clientWidth; at 1440x900 the current movement and End column are visible inside the viewport without horizontal scroll; at 390x844 the now badge bounding box does not overlap progress counts, note state and adjacent mark bounding boxes do not overlap (gap >= 6px or stacked), and each depends-on relationship renders as a distinct visual indicator that highlights or jumps to the depended-on part when activated. Not yet in exam G."; }
    part ver44 : VerificationCase { :>> id = "VER-44"; :>> exam = false; :>> covers = ("INK-R74");
      :>> steps = "Inspect /score and / navigation and computed colors: Score/Graph view switches and symphony/solo selectors render as a segmented control or pill tab bar with an explicit active style (not plain underlined links), and computed foreground-to-background contrast ratios for note, mark, header and Needs-you text are >= 4.5:1 with staff lines subordinate. Not yet in exam G."; }
    part ver45 : VerificationCase { :>> id = "VER-45"; :>> exam = false; :>> covers = ("INK-R75");
      :>> steps = "Render / in a headless browser on the 23-node example symphony fixture: rendered node positions span both X and Y axes (not collinear in one vertical column), edges use routed or curved paths that remain visually distinguishable, and depends-on edges render with a distinct stroke color/style matching the legend. Not yet in exam G."; }
    part ver46 : VerificationCase { :>> id = "VER-46"; :>> exam = false; :>> covers = ("INK-R76");
      :>> steps = "Render / on the example symphony fixture: each node displays its kind once as a compact chip plus a meaningful human title (no duplicated 'task | task' or 'blocker | blocker' prefix and no ~30-char truncation hiding the title), and clicking a node shows its full raw row text and metadata in the detail inspector. Not yet in exam G."; }
    part ver47 : VerificationCase { :>> id = "VER-47"; :>> exam = false; :>> covers = ("INK-R77");
      :>> steps = "Render / in a headless browser at 390x844 and 1440x900: at both sizes document.documentElement.scrollWidth <= document.documentElement.clientWidth; at 390x844 every header item and legend entry fits within 390px without clipping, and at rest (no node selected) the detail inspector does not occlude the graph canvas, opening only on node tap or stacking below the graph. Not yet in exam G."; }
  }
}
