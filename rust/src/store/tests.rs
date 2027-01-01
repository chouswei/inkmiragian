use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};

use super::*;
use crate::rename::testing::{env, recorder, turn};

#[derive(Default)]
struct State {
    entries: BTreeMap<(String, String), String>,
    /// Operations that fail, as `"read"`, `"write"` or `"remove"`.
    broken: Vec<&'static str>,
    /// Entries, as (service, key), that cannot be understood.
    unreadable: Vec<(String, String)>,
    calls: Vec<(&'static str, String, String)>,
}

#[derive(Clone, Default)]
struct Fake(Arc<Mutex<State>>);

impl Fake {
    fn breaking(broken: &[&'static str]) -> Self {
        let fake = Fake::default();
        fake.0.lock().unwrap().broken = broken.to_vec();
        fake
    }

    fn put(&self, service: &str, key: &str, value: &str) {
        let at = (service.to_owned(), key.to_owned());
        self.0.lock().unwrap().entries.insert(at, value.to_owned());
    }

    fn names(&self) -> Vec<String> {
        let state = self.0.lock().unwrap();
        state
            .entries
            .keys()
            .map(|(s, k)| format!("{s} {k}"))
            .collect()
    }

    fn call(
        &self,
        op: &'static str,
        service: &str,
        key: &str,
    ) -> Result<(String, String), KeychainFailure> {
        let mut state = self.0.lock().unwrap();
        state.calls.push((op, service.to_owned(), key.to_owned()));
        if state.broken.contains(&op) {
            return Err(KeychainFailure);
        }
        Ok((service.to_owned(), key.to_owned()))
    }
}

impl Keychain for Fake {
    fn read(&self, service: &str, key: &str) -> Result<Entry, KeychainFailure> {
        let at = self.call("read", service, key)?;
        let state = self.0.lock().unwrap();
        if state.unreadable.contains(&at) {
            return Ok(Entry::Unreadable);
        }
        Ok(state
            .entries
            .get(&at)
            .map_or(Entry::Missing, |v| Entry::Value(v.clone())))
    }

    fn write(&self, service: &str, key: &str, value: &str) -> Result<(), KeychainFailure> {
        let at = self.call("write", service, key)?;
        self.0.lock().unwrap().entries.insert(at, value.to_owned());
        Ok(())
    }

    fn remove(&self, service: &str, key: &str) -> Result<(), KeychainFailure> {
        let at = self.call("remove", service, key)?;
        self.0.lock().unwrap().entries.remove(&at);
        Ok(())
    }
}

fn open(
    dir: &Path,
    pairs: &[(&str, &str)],
    fake: Option<&Fake>,
    say: &Say,
) -> Result<Box<dyn SecretStore>, Error> {
    let keychain = fake.map(|f| Box::new(f.clone()) as Box<dyn Keychain>);
    open_store_with(dir, &env(pairs), keychain, Platform::Linux, say)
}

fn refusal(result: Result<impl Sized, Error>) -> (RefusalCode, String) {
    match result {
        Err(Error::Refusal(r)) => (r.code, r.message),
        Err(e) => panic!("not a refusal: {e}"),
        Ok(_) => panic!("not refused"),
    }
}

#[cfg(unix)]
fn mode(path: &Path) -> u32 {
    use std::os::unix::fs::PermissionsExt;
    fs::metadata(path).unwrap().permissions().mode() & 0o777
}

#[test]
fn the_file_store_sets_gets_and_deletes() {
    let tmp = tempfile::tempdir().unwrap();
    let store = FileSecretStore::new(tmp.path().join("secrets"));
    assert_eq!(store.kind(), StoreKind::File);
    assert_eq!(store.get("account:h").unwrap(), None);
    store.set("account:h", "a longer value").unwrap();
    store.set("account:h", "short").unwrap();
    assert_eq!(store.get("account:h").unwrap().as_deref(), Some("short"));
    assert!(tmp.path().join("secrets/account_h.secret").is_file());
    store.delete("account:h").unwrap();
    store.delete("account:h").unwrap();
    assert_eq!(store.get("account:h").unwrap(), None);
}

#[test]
fn key_names_cannot_leave_the_directory() {
    let tmp = tempfile::tempdir().unwrap();
    let store = FileSecretStore::new(tmp.path().join("secrets"));
    for bad in ["", "a/b", "../x", "bad key;", &"a".repeat(97)] {
        assert!(store.set(bad, "v").is_err(), "{bad}");
        assert!(store.delete(bad).is_err(), "{bad}");
        assert_eq!(store.get(bad).unwrap(), None);
        let kc = KeychainStore::new(Box::new(Fake::default()), recorder().0);
        assert!(
            kc.get(bad).is_err() && kc.set(bad, "v").is_err() && kc.delete(bad).is_err(),
            "{bad}"
        );
    }
    assert!(!tmp.path().join("x.secret").exists());
}

#[cfg(unix)]
#[test]
fn files_are_0600_in_0700_directories_even_when_they_were_wider() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join("config");
    let secrets = dir.join("secrets");
    let store = FileSecretStore::new(&secrets);
    store.set("desk:d", "v1-longer").unwrap();
    let file = secrets.join("desk_d.secret");
    assert_eq!(
        (mode(&dir), mode(&secrets), mode(&file)),
        (0o700, 0o700, 0o600)
    );
    restrict(&secrets, 0o755).unwrap();
    restrict(&file, 0o644).unwrap();
    store.set("desk:d", "v2").unwrap();
    assert_eq!((mode(&secrets), mode(&file)), (0o700, 0o600));
    assert_eq!(fs::read_to_string(&file).unwrap(), "v2");
}

#[test]
fn a_usable_keychain_is_picked_and_the_probe_touches_only_the_new_name() {
    let _turn = turn();
    let tmp = tempfile::tempdir().unwrap();
    let fake = Fake::default();
    fake.put("inkmiragian", "probe", "keep");
    let (say, lines) = recorder();
    for pairs in [
        &[][..],
        &[("SYSTEMIRAGIAN_KEYCHAIN", "auto")],
        &[("SYSTEMIRAGIAN_KEYCHAIN", "keychain")],
    ] {
        let store = open(tmp.path(), pairs, Some(&fake), &say).unwrap();
        assert_eq!(store.kind(), StoreKind::Keychain);
    }
    assert_eq!(fake.names(), ["inkmiragian probe"]);
    assert!(lines.lock().unwrap().is_empty());
}

#[test]
fn without_a_usable_keychain_auto_falls_back_with_one_notice_and_keychain_refuses() {
    let _turn = turn();
    let tmp = tempfile::tempdir().unwrap();
    for fake in [
        None,
        Some(Fake::breaking(&["write"])),
        Some(Fake::breaking(&["read"])),
    ] {
        let (say, lines) = recorder();
        let store = open(tmp.path(), &[], fake.as_ref(), &say).unwrap();
        assert_eq!(store.kind(), StoreKind::File);
        {
            let lines = lines.lock().unwrap();
            assert_eq!(lines.len(), 1);
            assert!(lines[0].contains("0600"));
            assert!(lines[0].contains(tmp.path().join("secrets").to_str().unwrap()));
            assert!(lines[0].contains("SYSTEMIRAGIAN_KEYCHAIN"));
        }
        store.set("account:h", "TOKEN-VALUE-XYZ").unwrap();
        assert_eq!(
            store.get("account:h").unwrap().as_deref(),
            Some("TOKEN-VALUE-XYZ")
        );
        let (code, message) = refusal(open(
            tmp.path(),
            &[("SYSTEMIRAGIAN_KEYCHAIN", "keychain")],
            fake.as_ref(),
            &say,
        ));
        assert_eq!(code, RefusalCode::NoKeychain);
        assert!(message.contains("SYSTEMIRAGIAN_KEYCHAIN"));
        assert_eq!(lines.lock().unwrap().len(), 1, "no notice with a refusal");
    }
}

#[test]
fn file_mode_neither_probes_nor_warns() {
    let _turn = turn();
    let tmp = tempfile::tempdir().unwrap();
    let fake = Fake::default();
    let (say, lines) = recorder();
    for mode in ["file", "off"] {
        let store = open(
            tmp.path(),
            &[("SYSTEMIRAGIAN_KEYCHAIN", mode)],
            Some(&fake),
            &say,
        )
        .unwrap();
        assert_eq!(store.kind(), StoreKind::File);
    }
    assert!(fake.0.lock().unwrap().calls.is_empty());
    assert!(lines.lock().unwrap().is_empty());
}

#[test]
fn the_mode_follows_the_variables_and_an_invalid_new_value_does_not_fall_back() {
    let _turn = turn();
    let tmp = tempfile::tempdir().unwrap();
    let (say, lines) = recorder();
    let refused = |pairs: &[(&str, &str)]| refusal(open(tmp.path(), pairs, None, &say));

    let (code, message) = refused(&[
        ("SYSTEMIRAGIAN_KEYCHAIN", "bogus"),
        ("INKMIRAGIAN_KEYCHAIN", "file"),
    ]);
    assert_eq!(code, RefusalCode::Usage);
    assert!(message.starts_with("SYSTEMIRAGIAN_KEYCHAIN ") && !message.contains("bogus"));
    let (code, _) = refused(&[
        ("SYSTEMIRAGIAN_KEYCHAIN", "keychain"),
        ("INKMIRAGIAN_KEYCHAIN", "file"),
    ]);
    assert_eq!(code, RefusalCode::NoKeychain);
    assert!(lines.lock().unwrap().is_empty());
    let (code, message) = refused(&[("INKMIRAGIAN_KEYCHAIN", "bogus")]);
    assert_eq!(code, RefusalCode::Usage);
    assert!(message.starts_with("INKMIRAGIAN_KEYCHAIN ") && !message.contains("bogus"));

    crate::rename::reset_notices();
    lines.lock().unwrap().clear();
    let legacy = &[
        ("SYSTEMIRAGIAN_KEYCHAIN", ""),
        ("INKMIRAGIAN_KEYCHAIN", "file"),
    ];
    assert_eq!(
        open(tmp.path(), legacy, None, &say).unwrap().kind(),
        StoreKind::File
    );
    assert_eq!(lines.lock().unwrap().len(), 1);
}

#[test]
fn writes_go_under_the_new_name_a_legacy_entry_is_read_once_warned_and_delete_removes_both() {
    let _turn = turn();
    let fake = Fake::default();
    let (say, lines) = recorder();
    let store = KeychainStore::new(Box::new(fake.clone()), say);
    assert_eq!(store.get("account:h").unwrap(), None);
    fake.put("inkmiragian", "account:h", "fake-legacy-1");
    fake.put("inkmiragian", "desk:d", "fake-legacy-2");
    assert_eq!(
        store.get("account:h").unwrap().as_deref(),
        Some("fake-legacy-1")
    );
    assert_eq!(
        store.get("desk:d").unwrap().as_deref(),
        Some("fake-legacy-2")
    );
    {
        let lines = lines.lock().unwrap();
        assert_eq!(lines.len(), 1);
        assert!(!lines[0].contains("fake-"));
    }
    store.set("account:h", "fake-new-1").unwrap();
    assert!(fake.names().contains(&"systemiragian account:h".to_owned()));
    assert_eq!(
        store.get("account:h").unwrap().as_deref(),
        Some("fake-new-1")
    );
    store.delete("account:h").unwrap();
    assert_eq!(store.get("account:h").unwrap(), None);
    assert_eq!(fake.names(), ["inkmiragian desk:d"]);
}

#[test]
fn an_unreadable_entry_does_not_bring_a_legacy_credential_back() {
    let fake = Fake::default();
    fake.put("inkmiragian", "desk:d", "fake-stale");
    let at = ("systemiragian".to_owned(), "desk:d".to_owned());
    fake.0.lock().unwrap().unreadable.push(at);
    let store = KeychainStore::new(Box::new(fake), recorder().0);
    assert_eq!(store.get("desk:d").unwrap(), None);
}

#[test]
fn a_keychain_error_is_reported_and_is_not_a_missing_entry() {
    let fake = Fake::breaking(&["read", "remove"]);
    fake.put("inkmiragian", "desk:d", "fake-legacy");
    let store = KeychainStore::new(Box::new(fake.clone()), recorder().0);
    assert_eq!(refusal(store.get("desk:d")).0, RefusalCode::NoKeychain);
    assert_eq!(
        fake.0.lock().unwrap().calls.len(),
        1,
        "the legacy entry is not tried"
    );
    assert_eq!(refusal(store.delete("desk:d")).0, RefusalCode::NoKeychain);
    assert_eq!(
        fake.0.lock().unwrap().calls.len(),
        3,
        "delete tries both entries"
    );

    let store = KeychainStore::new(Box::new(Fake::breaking(&["write"])), recorder().0);
    let err = store.set("desk:d", "fake-value").unwrap_err();
    assert_eq!(err.to_string(), "the keychain refused the write");
}

/// Needs a running, unlocked Secret Service, so it is not part of the default run. With a throwaway keyring:
///
/// ```sh
/// HOME=$(mktemp -d) dbus-run-session -- sh -c \
///   'echo test | gnome-keyring-daemon --unlock --components=secrets >/dev/null; cargo test -- --ignored'
/// ```
#[cfg(target_os = "linux")]
#[test]
#[ignore = "needs a running Secret Service"]
fn the_real_secret_service_round_trips_and_reads_a_legacy_entry() {
    let keychain = os::keychain().unwrap();
    let key = "test:round-trip";
    let store = KeychainStore::new(os::keychain().unwrap(), recorder().0);
    assert!(store.probe());
    assert_eq!(store.get(key).unwrap(), None);
    keychain.write(LEGACY_NAME, key, "fake-legacy").unwrap();
    assert_eq!(store.get(key).unwrap().as_deref(), Some("fake-legacy"));
    store.set(key, "fake-new-1").unwrap();
    store.set(key, "fake-new-2").unwrap();
    assert_eq!(store.get(key).unwrap().as_deref(), Some("fake-new-2"));
    store.delete(key).unwrap();
    assert_eq!(store.get(key).unwrap(), None);
}
