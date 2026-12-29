/*
  inkmiragian -- verification cases, draft 2026-12-18.
  VER-02..VER-15 are the exam G cases (sandbox /workspace/inkmirage-sandbox, gateway 28770,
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
      :>> steps = "Inspect: seven tools only (including schematic_digest, INK-R48), no propose, GUI placeholder read-only, TS Node 22 packaging, every code file cites an INK-R id."; }
    part ver02 : VerificationCase { :>> id = "VER-02"; :>> exam = true; :>> covers = ("INK-R14","INK-R15","INK-R16","INK-R29");
      :>> steps = "Against a stub account: login shows code and URL and blocks until approval; status, switch, refresh, logout (revoke seen server side, local copy gone); --with-token via stdin."; }
    part ver03 : VerificationCase { :>> id = "VER-03"; :>> exam = true; :>> covers = ("INK-R02","INK-R05","INK-R06","INK-R07","INK-R08","INK-R23","INK-R28","INK-R38");
      :>> steps = "MCP client over stdio: desks_list, desk_status, desk_diff, desk_pull of several files, and --all (which leaves out proposals/), on an unstamped repo gives branch, commit of exactly the changed applied files and the stamp, PR step; tool annotations checked. desk_call checks the allowlist before connecting and retries temporarily_unavailable with backoff."; }
    part ver04 : VerificationCase { :>> id = "VER-04"; :>> exam = true; :>> covers = ("INK-R02");
      :>> steps = "Install into a clean prefix as a customer would; stdio server starts and opens no port."; }
    part ver05 : VerificationCase { :>> id = "VER-05"; :>> exam = true; :>> covers = ("INK-R04","INK-R26");
      :>> steps = "Repeat VER-03 calls through the CLI; results match; exit codes 0, 1, 2."; }
    part ver06 : VerificationCase { :>> id = "VER-06"; :>> exam = true; :>> covers = ("INK-R08","INK-R13");
      :>> steps = "Pull opens PR on branch desk-pull/<rev>; no merge, no push to default branch, no force."; }
    part ver07 : VerificationCase { :>> id = "VER-07"; :>> exam = true; :>> covers = ("INK-R06","INK-R08","INK-R18","INK-R33","INK-R37");
      :>> steps = "Pull again is a no-op. Change the desk: status drifted, pull opens a new PR. Stamp has projectId, rev, desk, stampVersion 2 and a file line per applied file (and release when pulled so). A release pull names the release in stamp, commit and PR; a sharing ticket file from the export is on disk but not in the commit."; }
    part ver08 : VerificationCase { :>> id = "VER-08"; :>> exam = true; :>> covers = ("INK-R09","INK-R10");
      :>> steps = "Tamper the applied file: stamp_verify fails (DRIFT). Local edit and dirty tree make desk_pull refuse; nothing written."; }
    part ver09 : VerificationCase { :>> id = "VER-09"; :>> exam = true; :>> covers = ("INK-R11","INK-R12","INK-R23");
      :>> steps = "desk_call: allowlisted read passes; a mutating or unknown call is refused notReadOnly; no propose tool listed."; }
    part ver10 : VerificationCase { :>> id = "VER-10"; :>> exam = true; :>> covers = ("INK-R16","INK-R22","INK-R30");
      :>> steps = "Secrets in the OS keychain; no usable keychain falls back to a token file mode 0600 in dir 0700 with one stderr notice; INKMIRAGIAN_KEYCHAIN=keychain refuses noKeychain, and =file uses the file with no notice; plain http to a non-loopback host refused; legacy key via --with-token works."; }
    part ver11 : VerificationCase { :>> id = "VER-11"; :>> exam = false; :>> covers = ("INK-R10","INK-R18","INK-R19");
      :>> steps = "CI-style run of stamp verify with network blocked and no token: ok on match, exit 1 on drift."; }
    part ver12 : VerificationCase { :>> id = "VER-12"; :>> exam = true; :>> covers = ("INK-R32","INK-R43");
      :>> steps = "mcp and non-view CLI open no listening socket (ss shows none); atelier view binds 127.0.0.1 only (never 0.0.0.0 or remote); HTTP MCP (INK-R03) is later."; }
    part ver13 : VerificationCase { :>> id = "VER-13"; :>> exam = true; :>> covers = ("INK-R20","INK-R21","INK-R32");
      :>> steps = "Sandbox desk logs hold no repo URL, branch, commit or git credential; only account and desk hosts contacted."; }
    part ver14 : VerificationCase { :>> id = "VER-14"; :>> exam = true; :>> covers = ("INK-R05","INK-R17");
      :>> steps = "Grep all MCP replies, CLI output and logs for the throwaway token and key: zero hits; no tool schema has a token field."; }
    part ver15 : VerificationCase { :>> id = "VER-15"; :>> exam = true; :>> covers = ("INK-R24","INK-R27","INK-R31");
      :>> steps = "Rejected token and empty export refuse with codes and write nothing; Endleaf and Copperleaf adapters refuse adapterStub."; }
    part ver16 : VerificationCase { :>> id = "VER-16"; :>> exam = false; :>> covers = ("INK-R39","INK-R40");
      :>> steps = "Against a loopback Datumleaf stub: desk call datumleaf with each of the 13 read tools (including neighbors, traverse, path and guide) passes with no Authorization header; prepare_write, submit_write and an unknown tool refuse notReadOnly before connecting; desk status, diff and pull on datumleaf refuse and write nothing. Not yet in exam G."; }
    part ver17 : VerificationCase { :>> id = "VER-17"; :>> exam = false; :>> covers = ("INK-R41");
      :>> steps = "Run --help, -h and help at the top level and after mcp, auth, each auth subcommand, desk, each desk subcommand, stamp and stamp verify: usage on stdout, exit 0. No command still exits 2. Not yet in exam G."; }
    part ver18 : VerificationCase { :>> id = "VER-18"; :>> exam = false; :>> covers = ("INK-R42");
      :>> steps = "Against a loopback Datumleaf stub returning a plain-text or JSON argument error (e.g. get_history with part instead of spec_id): desk call datumleaf returns invalidArguments carrying the stub's argument error text instead of unreadable reply, with credentials redacted. Not yet in exam G."; }
    part ver19 : VerificationCase { :>> id = "VER-19"; :>> exam = false; :>> covers = ("INK-R43","INK-R46");
      :>> steps = "Against loopback Atelier, SysMLEdge and Datumleaf stubs: inkmiragian atelier view binds 127.0.0.1 only, rejects non-GET requests, calls only search/read/traverse/changes, desk_status and resolve_part/get_history, reads the Atelier key from KeyStore, and leaks zero credentials in HTML, JSON or logs. Not yet in exam G."; }
    part ver20 : VerificationCase { :>> id = "VER-20"; :>> exam = false; :>> covers = ("INK-R44","INK-R45","INK-R47");
      :>> steps = "With fixture Atelier rows referencing a moved desk rev, a proposal and a moved Datumleaf partId@atSeq: atelier view builds atelierRow, deskRev, proposal and datumleafPart nodes with edges, flags moved desk rev and part seq as stale=true with currentRef, and exposes no write controls (v1 single-session read-only). Not yet in exam G."; }
    part ver21 : VerificationCase { :>> id = "VER-21"; :>> exam = false; :>> covers = ("INK-R48","INK-R50","INK-R52","INK-R53","INK-R54");
      :>> steps = "Dry-run schematic_digest on the synthetic two-sheet fixture: the MCP server lists seven tools including schematic_digest; counts match the fixture for the eight node kinds and eleven edge kinds; nets link to pins and pins to parts; gates, segments and labels carry their sheet; xref labels are flagged; no position, wire point or junction is in the output; a bus gives a warning with its count; a non-XML file refuses; no connection to MemNet is made. Inspect the repo and package for synthetic fixtures only. Not yet in exam G."; }
    part ver22 : VerificationCase { :>> id = "VER-22"; :>> exam = false; :>> covers = ("INK-R48","INK-R49","INK-R51");
      :>> steps = "Against a throwaway local memnet serve on 127.0.0.1 with the circuit SCHEMA map: write the synthetic fixture, write it again, and the node and edge counts are unchanged; change the fixture, and removed items are stale=true, deleted only with prune; properties added by hand survive; the same file again is a no-op; dryRun false without session refuses; a session missing a label refuses with the map lines; a non-loopback serve host refuses; no session id in output or logs. Not yet in exam G."; }
  }
}
