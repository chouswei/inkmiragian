//! The OS keychains. Entry names and stored forms are those of the Node release, which wrote them through
//! `secret-tool`, `security` and `advapi32`, so that its entries stay readable.

use super::Keychain;

#[cfg(target_os = "linux")]
mod imp {
    use std::collections::HashMap;

    use secret_service::blocking::SecretService;
    use secret_service::EncryptionType;

    use crate::store::{Entry, Keychain, KeychainFailure};

    /// The Linux Secret Service. An entry has the attributes `service` and `key`, as `secret-tool` writes them.
    pub struct Os;

    /// The client blocks on its own runtime, which must not happen on a thread that is already inside one.
    fn off_runtime<T: Send>(
        f: impl FnOnce() -> Result<T, secret_service::Error> + Send,
    ) -> Result<T, KeychainFailure> {
        std::thread::scope(|s| s.spawn(f).join())
            .map_err(|_| KeychainFailure)?
            .map_err(|_| KeychainFailure)
    }

    fn attributes<'a>(service: &'a str, key: &'a str) -> HashMap<&'a str, &'a str> {
        HashMap::from([("service", service), ("key", key)])
    }

    impl Keychain for Os {
        fn read(&self, service: &str, key: &str) -> Result<Entry, KeychainFailure> {
            off_runtime(|| {
                let ss = SecretService::connect(EncryptionType::Dh)?;
                let found = ss.search_items(attributes(service, key))?;
                let item = match (found.unlocked.first(), found.locked.first()) {
                    (Some(item), _) => item,
                    (None, Some(item)) => {
                        item.unlock()?;
                        item
                    }
                    (None, None) => return Ok(Entry::Missing),
                };
                let secret = item.get_secret()?;
                Ok(match String::from_utf8(secret) {
                    Ok(v) if v.is_empty() => Entry::Missing,
                    Ok(v) => Entry::Value(v),
                    Err(_) => Entry::Unreadable,
                })
            })
        }

        fn write(&self, service: &str, key: &str, value: &str) -> Result<(), KeychainFailure> {
            off_runtime(|| {
                let ss = SecretService::connect(EncryptionType::Dh)?;
                let collection = ss.get_default_collection()?;
                if collection.is_locked()? {
                    collection.unlock()?;
                }
                let mut attributes = attributes(service, key);
                attributes.insert("xdg:schema", "org.freedesktop.Secret.Generic");
                collection.create_item(
                    service,
                    attributes,
                    value.as_bytes(),
                    true,
                    "text/plain",
                )?;
                Ok(())
            })
        }

        fn remove(&self, service: &str, key: &str) -> Result<(), KeychainFailure> {
            off_runtime(|| {
                let ss = SecretService::connect(EncryptionType::Dh)?;
                let found = ss.search_items(attributes(service, key))?;
                for item in &found.unlocked {
                    item.delete()?;
                }
                for item in &found.locked {
                    item.unlock()?;
                    item.delete()?;
                }
                Ok(())
            })
        }
    }
}

#[cfg(target_os = "macos")]
mod imp {
    use keyring::{Entry as Item, Error};

    use crate::store::{Entry, Keychain, KeychainFailure};

    /// The macOS Keychain. A generic password (service, account) holding the value as hex text.
    pub struct Os;

    fn item(service: &str, key: &str) -> Result<Item, KeychainFailure> {
        Item::new(service, key).map_err(|_| KeychainFailure)
    }

    fn unhex(text: &str) -> Option<String> {
        let digit = |b: u8| matches!(b, b'0'..=b'9' | b'a'..=b'f');
        if text.is_empty() || text.len() % 2 != 0 || !text.bytes().all(digit) {
            return None;
        }
        let bytes = (0..text.len())
            .step_by(2)
            .map(|i| u8::from_str_radix(&text[i..i + 2], 16))
            .collect::<Result<Vec<_>, _>>()
            .ok()?;
        Some(String::from_utf8_lossy(&bytes).into_owned())
    }

    impl Keychain for Os {
        fn read(&self, service: &str, key: &str) -> Result<Entry, KeychainFailure> {
            match item(service, key)?.get_secret() {
                Ok(secret) => Ok(std::str::from_utf8(&secret)
                    .ok()
                    .and_then(|t| unhex(t.trim()))
                    .map_or(Entry::Unreadable, Entry::Value)),
                Err(Error::NoEntry) => Ok(Entry::Missing),
                Err(_) => Err(KeychainFailure),
            }
        }

        fn write(&self, service: &str, key: &str, value: &str) -> Result<(), KeychainFailure> {
            let hex: String = value.bytes().map(|b| format!("{b:02x}")).collect();
            item(service, key)?
                .set_secret(hex.as_bytes())
                .map_err(|_| KeychainFailure)
        }

        fn remove(&self, service: &str, key: &str) -> Result<(), KeychainFailure> {
            match item(service, key)?.delete_credential() {
                Ok(()) | Err(Error::NoEntry) => Ok(()),
                Err(_) => Err(KeychainFailure),
            }
        }
    }
}

#[cfg(windows)]
mod imp {
    use keyring::{Entry as Item, Error};

    use crate::rename::NAME;
    use crate::store::{Entry, Keychain, KeychainFailure};

    /// Windows Credential Manager. A generic credential with target `<service>:<key>` holding the value's UTF-8 bytes.
    pub struct Os;

    fn item(service: &str, key: &str) -> Result<Item, KeychainFailure> {
        Item::new_with_target(&format!("{service}:{key}"), service, NAME)
            .map_err(|_| KeychainFailure)
    }

    impl Keychain for Os {
        fn read(&self, service: &str, key: &str) -> Result<Entry, KeychainFailure> {
            match item(service, key)?.get_secret() {
                Ok(secret) if secret.is_empty() => Err(KeychainFailure),
                Ok(secret) => Ok(Entry::Value(String::from_utf8_lossy(&secret).into_owned())),
                Err(Error::NoEntry) => Ok(Entry::Missing),
                Err(_) => Err(KeychainFailure),
            }
        }

        fn write(&self, service: &str, key: &str, value: &str) -> Result<(), KeychainFailure> {
            item(service, key)?
                .set_secret(value.as_bytes())
                .map_err(|_| KeychainFailure)
        }

        fn remove(&self, service: &str, key: &str) -> Result<(), KeychainFailure> {
            match item(service, key)?.delete_credential() {
                Ok(()) | Err(Error::NoEntry) => Ok(()),
                Err(_) => Err(KeychainFailure),
            }
        }
    }
}

pub fn keychain() -> Option<Box<dyn Keychain>> {
    #[cfg(any(target_os = "linux", target_os = "macos", windows))]
    return Some(Box::new(imp::Os));
    #[cfg(not(any(target_os = "linux", target_os = "macos", windows)))]
    return None;
}
