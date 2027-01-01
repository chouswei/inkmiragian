//! INK-R16. Secrets (account tokens, legacy desk keys) live in the OS keychain; with none usable they fall back to a
//! 0600 file inside a 0700 directory (SYSTEMIRAGIAN_KEYCHAIN: auto, keychain or file). Only the CLI writes them
//! (INK-R17); no MCP tool reads or returns a secret.

use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};

use crate::errors::{Error, Refusal, RefusalCode};
use crate::rename::{env_var, notice_once, Env, EnvSuffix, Say, LEGACY_NAME, NAME};

mod os;

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum StoreKind {
    Keychain,
    File,
}

pub trait SecretStore: Send + Sync {
    fn kind(&self) -> StoreKind;
    fn get(&self, key: &str) -> Result<Option<String>, Error>;
    fn set(&self, key: &str, value: &str) -> Result<(), Error>;
    fn delete(&self, key: &str) -> Result<(), Error>;
}

fn check_key(key: &str) -> Result<(), Error> {
    let ok = (1..=96).contains(&key.len())
        && key
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b':' | b'-'));
    if ok {
        Ok(())
    } else {
        Err(Error::Failed("secret key name is not valid".to_owned()))
    }
}

#[cfg(unix)]
fn restrict(path: &Path, mode: u32) -> io::Result<()> {
    use std::os::unix::fs::PermissionsExt;
    fs::set_permissions(path, fs::Permissions::from_mode(mode))
}

#[cfg(not(unix))]
fn restrict(_path: &Path, _mode: u32) -> io::Result<()> {
    Ok(())
}

/// Writes mode 0600 in a 0700 directory, also when the file already existed (a permissive umask must not widen it).
pub fn write_private(dir: &Path, name: &str, data: &str) -> io::Result<()> {
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
    builder.create(dir)?;
    restrict(dir, 0o700)?;

    let path = dir.join(name);
    let mut options = fs::OpenOptions::new();
    options.write(true).create(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let mut file = options.open(&path)?;
    // Narrow an existing file before the secret goes into it.
    restrict(&path, 0o600)?;
    file.set_len(0)?;
    file.write_all(data.as_bytes())
}

pub struct FileSecretStore {
    dir: PathBuf,
}

impl FileSecretStore {
    pub fn new(dir: impl Into<PathBuf>) -> Self {
        FileSecretStore { dir: dir.into() }
    }

    fn file_name(key: &str) -> Result<String, Error> {
        check_key(key)?;
        Ok(format!("{}.secret", key.replace(':', "_")))
    }
}

impl SecretStore for FileSecretStore {
    fn kind(&self) -> StoreKind {
        StoreKind::File
    }

    fn get(&self, key: &str) -> Result<Option<String>, Error> {
        // As the Node release: a name that is not valid, like a file that cannot be read, holds nothing.
        let Ok(name) = Self::file_name(key) else {
            return Ok(None);
        };
        Ok(fs::read(self.dir.join(name))
            .ok()
            .map(|b| String::from_utf8_lossy(&b).into_owned()))
    }

    fn set(&self, key: &str, value: &str) -> Result<(), Error> {
        write_private(&self.dir, &Self::file_name(key)?, value)?;
        Ok(())
    }

    fn delete(&self, key: &str) -> Result<(), Error> {
        match fs::remove_file(self.dir.join(Self::file_name(key)?)) {
            Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e.into()),
            _ => Ok(()),
        }
    }
}

/// A keychain entry: its value, that there is none, or one that cannot be understood.
#[derive(Clone, PartialEq, Eq)]
pub enum Entry {
    Missing,
    Value(String),
    Unreadable,
}

/// The keychain could not answer. It carries no text, so that none of the system's is repeated.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct KeychainFailure;

/// One operating system keychain. An entry is named by a service (`systemiragian` or `inkmiragian`) and a key.
pub trait Keychain: Send + Sync {
    /// `Ok(Entry::Missing)` only when the keychain says there is no such entry.
    fn read(&self, service: &str, key: &str) -> Result<Entry, KeychainFailure>;
    fn write(&self, service: &str, key: &str, value: &str) -> Result<(), KeychainFailure>;
    /// Removing an entry that is not there succeeds.
    fn remove(&self, service: &str, key: &str) -> Result<(), KeychainFailure>;
}

/// INK-R120: a keychain error is reported; it is never taken for a missing entry.
fn keychain_failed(doing: &str) -> Error {
    Refusal::new(
        RefusalCode::NoKeychain,
        format!("the OS keychain could not {doing} the credential; unlock it and try again"),
    )
    .into()
}

/// INK-R119, INK-R120: entries are written under the systemiragian name. A read that finds none there reads the legacy
/// inkmiragian entry, and a delete removes both, so a logout cannot bring an old credential back.
pub struct KeychainStore {
    keychain: Box<dyn Keychain>,
    say: Say,
}

impl KeychainStore {
    pub fn new(keychain: Box<dyn Keychain>, say: Say) -> Self {
        KeychainStore { keychain, say }
    }

    fn read(&self, service: &str, key: &str) -> Result<Entry, Error> {
        self.keychain
            .read(service, key)
            .map_err(|_| keychain_failed("read"))
    }

    /// INK-R16: a real round trip under the new name only.
    pub fn probe(&self) -> bool {
        let trip = || -> Result<bool, KeychainFailure> {
            self.keychain.write(NAME, "probe", "ok")?;
            let read = self.keychain.read(NAME, "probe")?;
            self.keychain.remove(NAME, "probe")?;
            Ok(read == Entry::Value("ok".to_owned()))
        };
        trip().unwrap_or(false)
    }
}

impl SecretStore for KeychainStore {
    fn kind(&self) -> StoreKind {
        StoreKind::Keychain
    }

    fn get(&self, key: &str) -> Result<Option<String>, Error> {
        check_key(key)?;
        match self.read(NAME, key)? {
            Entry::Value(v) => return Ok(Some(v)),
            Entry::Unreadable => return Ok(None),
            Entry::Missing => {}
        }
        let Entry::Value(old) = self.read(LEGACY_NAME, key)? else {
            return Ok(None);
        };
        notice_once(
            "keychain",
            &format!(
                "read a credential from the legacy {LEGACY_NAME} keychain entry; new writes use {NAME}"
            ),
            &self.say,
        );
        Ok(Some(old))
    }

    fn set(&self, key: &str, value: &str) -> Result<(), Error> {
        check_key(key)?;
        self.keychain
            .write(NAME, key, value)
            .map_err(|_| Error::Failed("the keychain refused the write".to_owned()))
    }

    fn delete(&self, key: &str) -> Result<(), Error> {
        check_key(key)?;
        // Both are tried, whatever the first one does.
        let new = self.keychain.remove(NAME, key);
        let old = self.keychain.remove(LEGACY_NAME, key);
        new.and(old).map_err(|_| keychain_failed("delete"))
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Platform {
    Linux,
    MacOs,
    Windows,
    Other,
}

impl Platform {
    pub const fn current() -> Self {
        if cfg!(target_os = "linux") {
            Platform::Linux
        } else if cfg!(target_os = "macos") {
            Platform::MacOs
        } else if cfg!(windows) {
            Platform::Windows
        } else {
            Platform::Other
        }
    }

    const fn keychain_advice(self) -> &'static str {
        match self {
            Platform::Linux => "unlock a Secret Service such as GNOME Keyring or KWallet",
            Platform::MacOs => "unlock the login keychain",
            Platform::Windows => "make Windows Credential Manager available",
            Platform::Other => "use macOS, Windows or Linux with a Secret Service",
        }
    }
}

/// INK-R16. Picks the secret store. SYSTEMIRAGIAN_KEYCHAIN (INK-R115; INK-R116 reads INKMIRAGIAN_KEYCHAIN): unset or
/// `auto` = the OS keychain (macOS Keychain, Windows Credential Manager, Linux Secret Service) after a real round trip,
/// else the 0600 token file in a 0700 directory with ONE stderr notice; `file` (or the old name `off`) = that file
/// without a keychain probe or notice; `keychain` = keychain only, refusing noKeychain when none is usable. Token
/// values are never logged.
///
/// Use [`open_store`] outside tests; `keychain` is the OS keychain of `platform`, if it has one.
pub fn open_store_with(
    dir: &Path,
    env: &Env,
    keychain: Option<Box<dyn Keychain>>,
    platform: Platform,
    say: &Say,
) -> Result<Box<dyn SecretStore>, Error> {
    let mode = env_var(env, EnvSuffix::Keychain, say);
    let file_dir = dir.join("secrets");
    let required = match mode.value.as_deref() {
        Some("file" | "off") => return Ok(Box::new(FileSecretStore::new(file_dir))),
        None | Some("auto") => false,
        Some("keychain") => true,
        Some(_) => {
            return Err(Refusal::new(
                RefusalCode::Usage,
                format!("{} must be auto, keychain or file.", mode.name),
            )
            .into())
        }
    };
    if let Some(keychain) = keychain {
        let store = KeychainStore::new(keychain, say.clone());
        if store.probe() {
            return Ok(Box::new(store));
        }
    }
    if required {
        return Err(Refusal::new(
            RefusalCode::NoKeychain,
            format!(
                "no OS keychain is available and {} is set to keychain, which forbids the token file; {}, or set it to file.",
                mode.name,
                platform.keychain_advice()
            ),
        )
        .into());
    }
    say(&format!(
        "{NAME}: no usable OS keychain; tokens are stored in 0600 files under {}. Set SYSTEMIRAGIAN_KEYCHAIN to keychain to require the keychain, or to file to use files without this notice.",
        file_dir.display()
    ));
    Ok(Box::new(FileSecretStore::new(file_dir)))
}

pub fn open_store(dir: &Path, env: &Env, say: &Say) -> Result<Box<dyn SecretStore>, Error> {
    open_store_with(dir, env, os::keychain(), Platform::current(), say)
}

#[cfg(test)]
mod tests;
