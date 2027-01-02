//! INK-R111 to INK-R126: the rename from inkmiragian to systemiragian. The legacy names that stay readable (INK-R113,
//! INK-R116, INK-R118, INK-R120) and the one-per-process stderr notices they raise (INK-R125) live here. They are kept
//! through every 0.x release (INK-R126).

use std::collections::{BTreeMap, HashSet};
use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

pub const NAME: &str = "systemiragian";
pub const LEGACY_NAME: &str = "inkmiragian";

/// A snapshot of the environment.
pub type Env = BTreeMap<String, String>;

pub fn process_env() -> Env {
    std::env::vars_os()
        .map(|(k, v)| {
            (
                k.to_string_lossy().into_owned(),
                v.to_string_lossy().into_owned(),
            )
        })
        .collect()
}

/// Where a notice line goes. It must write to stderr.
pub type Say = Arc<dyn Fn(&str) + Send + Sync>;

/// INK-R125: the default sink of every notice.
pub fn stderr_say() -> Say {
    Arc::new(|line| eprintln!("{line}"))
}

static SAID: Mutex<Option<HashSet<String>>> = Mutex::new(None);

fn said() -> MutexGuard<'static, Option<HashSet<String>>> {
    SAID.lock().unwrap_or_else(PoisonError::into_inner)
}

/// INK-R125: at most one notice per legacy interface in this process.
pub fn notice_once(legacy_interface: &str, line: &str, say: &Say) {
    let first = said()
        .get_or_insert_default()
        .insert(legacy_interface.to_owned());
    if first {
        say(&format!("{NAME}: {line}"));
    }
}

/// Test seam: forgets which notices this process already printed.
pub fn reset_notices() {
    *said() = None;
}

/// INK-R113: called with argv[0]; says so when the deprecated command name started the process.
pub fn announce_alias(argv0: Option<&OsStr>, say: &Say) {
    let Some(file) = argv0.and_then(|a| Path::new(a).file_name()) else {
        return;
    };
    let file = file.to_string_lossy();
    let stem = match file.rsplit_once('.') {
        Some((stem, ext))
            if ["cmd", "ps1", "exe"]
                .iter()
                .any(|e| ext.eq_ignore_ascii_case(e)) =>
        {
            stem
        }
        _ => &file,
    };
    if stem == LEGACY_NAME {
        notice_once(
            "cli",
            &format!("the command {LEGACY_NAME} is deprecated; use {NAME}"),
            say,
        );
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EnvSuffix {
    ConfigDir,
    Keychain,
    AtelierSession,
}

impl EnvSuffix {
    pub const fn as_str(self) -> &'static str {
        match self {
            EnvSuffix::ConfigDir => "CONFIG_DIR",
            EnvSuffix::Keychain => "KEYCHAIN",
            EnvSuffix::AtelierSession => "ATELIER_SESSION",
        }
    }
}

/// The value of one renamed variable, and the name of the variable it came from (for refusal texts).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EnvVar {
    pub name: String,
    pub value: Option<String>,
}

/// INK-R115, INK-R116: `SYSTEMIRAGIAN_<suffix>` when non-empty, else a non-empty `INKMIRAGIAN_<suffix>` with a warning
/// that names both variables and never the value.
pub fn env_var(env: &Env, suffix: EnvSuffix, say: &Say) -> EnvVar {
    let suffix = suffix.as_str();
    let name = format!("SYSTEMIRAGIAN_{suffix}");
    let legacy = format!("INKMIRAGIAN_{suffix}");
    let set = |n: &str| env.get(n).filter(|v| !v.is_empty()).cloned();
    if let Some(value) = set(&name) {
        return EnvVar {
            name,
            value: Some(value),
        };
    }
    let Some(old) = set(&legacy) else {
        return EnvVar { name, value: None };
    };
    notice_once(
        &format!("env:{suffix}"),
        &format!("{legacy} is deprecated; set {name} instead"),
        say,
    );
    EnvVar {
        name: legacy,
        value: Some(old),
    }
}

fn home_dir(env: &Env) -> PathBuf {
    match env.get("HOME").filter(|v| !v.is_empty()) {
        Some(home) => PathBuf::from(home),
        // Deprecated at the minimum supported Rust version only.
        #[allow(deprecated)]
        None => std::env::home_dir().unwrap_or_default(),
    }
}

/// INK-R117, INK-R118: with no directory in the environment, `systemiragian` under the configuration base; a legacy
/// `inkmiragian` directory there is used in place only while the new one does not exist. Nothing is moved or deleted.
pub fn default_config_dir(env: &Env, say: &Say) -> PathBuf {
    let base = match env.get("XDG_CONFIG_HOME").filter(|v| !v.is_empty()) {
        Some(xdg) => PathBuf::from(xdg),
        None => home_dir(env).join(".config"),
    };
    let dir = base.join(NAME);
    let legacy = base.join(LEGACY_NAME);
    if dir.exists() || !legacy.is_dir() {
        return dir;
    }
    notice_once(
        "configDir",
        &format!(
            "using the legacy configuration directory {}; the new name is {}",
            legacy.display(),
            dir.display()
        ),
        say,
    );
    legacy
}

/// Notices are per process, so the tests that count them take turns.
#[cfg(test)]
pub(crate) mod testing {
    use super::*;

    static TURN: Mutex<()> = Mutex::new(());

    pub fn turn() -> MutexGuard<'static, ()> {
        let guard = TURN.lock().unwrap_or_else(PoisonError::into_inner);
        reset_notices();
        guard
    }

    pub fn recorder() -> (Say, Arc<Mutex<Vec<String>>>) {
        let lines = Arc::new(Mutex::new(Vec::new()));
        let sink = lines.clone();
        let say: Say = Arc::new(move |l| sink.lock().unwrap().push(l.to_owned()));
        (say, lines)
    }

    pub fn env(pairs: &[(&str, &str)]) -> Env {
        pairs
            .iter()
            .map(|(k, v)| ((*k).to_owned(), (*v).to_owned()))
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::testing::{env, recorder, turn};
    use super::*;

    #[test]
    fn each_variable_new_old_both_new_empty_and_the_warning_never_holds_a_value() {
        let _turn = turn();
        for suffix in [
            EnvSuffix::ConfigDir,
            EnvSuffix::Keychain,
            EnvSuffix::AtelierSession,
        ] {
            let now = format!("SYSTEMIRAGIAN_{}", suffix.as_str());
            let old = format!("INKMIRAGIAN_{}", suffix.as_str());
            let (n, o) = (now.as_str(), old.as_str());
            type Case<'a> = (Vec<(&'a str, &'a str)>, Option<&'a str>, usize);
            let cases: [Case; 6] = [
                (vec![], None, 0),
                (vec![(n, "new-value")], Some("new-value"), 0),
                (vec![(o, "old-value")], Some("old-value"), 1),
                (
                    vec![(n, "new-value"), (o, "old-value")],
                    Some("new-value"),
                    0,
                ),
                (vec![(n, ""), (o, "old-value")], Some("old-value"), 1),
                (vec![(n, ""), (o, "")], None, 0),
            ];
            for (pairs, want, warnings) in cases {
                reset_notices();
                let (say, lines) = recorder();
                let e = env(&pairs);
                assert_eq!(env_var(&e, suffix, &say).value.as_deref(), want);
                assert_eq!(env_var(&e, suffix, &say).value.as_deref(), want);
                let lines = lines.lock().unwrap();
                assert_eq!(lines.len(), warnings, "{pairs:?}");
                if warnings > 0 {
                    assert!(lines[0].contains(n) && lines[0].contains(o));
                    assert!(!lines[0].contains("-value"));
                }
            }
        }
    }

    #[test]
    fn the_alias_is_told_from_argv0_and_announced_once() {
        let _turn = turn();
        let (say, lines) = recorder();
        let run = |a: &str| announce_alias(Some(OsStr::new(a)), &say);
        announce_alias(None, &say);
        run("/usr/bin/systemiragian");
        run("/x/dist/bin.js");
        run("/usr/bin/inkmiragian.sh");
        assert!(lines.lock().unwrap().is_empty());
        run("/usr/bin/inkmiragian");
        run("/usr/bin/inkmiragian.EXE");
        assert_eq!(
            *lines.lock().unwrap(),
            ["systemiragian: the command inkmiragian is deprecated; use systemiragian"]
        );
    }

    #[test]
    fn new_only_legacy_only_and_both_under_home_and_xdg() {
        let _turn = turn();
        for xdg in [false, true] {
            let root = tempfile::tempdir().unwrap();
            let r = root.path().to_str().unwrap();
            let e = if xdg {
                let unused = format!("{r}/unused");
                let cfg = format!("{r}/.config");
                env(&[("HOME", &unused), ("XDG_CONFIG_HOME", &cfg)])
            } else {
                env(&[("HOME", r), ("XDG_CONFIG_HOME", "")])
            };
            let dir = root.path().join(".config/systemiragian");
            let legacy = root.path().join(".config/inkmiragian");
            let (say, lines) = recorder();
            let pick = || {
                reset_notices();
                default_config_dir(&e, &say)
            };
            assert_eq!(pick(), dir, "neither");
            std::fs::create_dir_all(&legacy).unwrap();
            std::fs::write(legacy.join("state.json"), "{}\n").unwrap();
            assert_eq!(pick(), legacy, "legacy only");
            assert_eq!(lines.lock().unwrap().len(), 1);
            std::fs::create_dir(&dir).unwrap();
            assert_eq!(pick(), dir, "both");
            assert_eq!(lines.lock().unwrap().len(), 1);
            assert!(legacy.join("state.json").exists(), "left alone");
            std::fs::remove_dir_all(&legacy).unwrap();
            assert_eq!(pick(), dir, "new only");
        }
    }
}
