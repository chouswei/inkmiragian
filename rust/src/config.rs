//! The configuration directory (dir 0700). Metadata only; secrets live in the `SecretStore` (INK-R16, INK-R115 to
//! INK-R118).

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use url::Url;

use crate::errors::{scrub, Error, Refusal, RefusalCode};
use crate::rename::{default_config_dir, env_var, Env, EnvSuffix, Say};
use crate::store::{write_private, SecretStore};

pub fn config_dir(env: &Env, say: &Say) -> PathBuf {
    match env_var(env, EnvSuffix::ConfigDir, say).value {
        Some(dir) => PathBuf::from(dir),
        None => default_config_dir(env, say),
    }
}

pub const DEFAULT_ACCOUNT_HOST: &str = "https://account.inkmirage.xyz";

fn insecure(message: &str) -> Refusal {
    Refusal::new(RefusalCode::InsecureUrl, message)
}

/// INK-R22: https only, except loopback (the Bearer token is sent to this URL).
pub fn assert_safe_url(raw: &str) -> Result<Url, Refusal> {
    let u = Url::parse(raw).map_err(|_| insecure("the URL is not a valid URL"))?;
    if !u.username().is_empty() || u.password().is_some_and(|p| !p.is_empty()) {
        return Err(insecure("the URL must not carry a user name or password"));
    }
    let loopback = matches!(u.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    if u.scheme() == "https" || (u.scheme() == "http" && loopback) {
        return Ok(u);
    }
    Err(insecure(
        "the URL must be https (plain http only for localhost or 127.0.0.1)",
    ))
}

fn is_desk_name(name: &str) -> bool {
    let word = |b: u8| b.is_ascii_lowercase() || b.is_ascii_digit();
    let bytes = name.as_bytes();
    (1..=32).contains(&bytes.len())
        && word(bytes[0])
        && bytes[1..]
            .iter()
            .all(|&b| word(b) || b == b'_' || b == b'-')
}

pub fn assert_desk_name(name: &str) -> Result<(), Refusal> {
    if is_desk_name(name) {
        Ok(())
    } else {
        Err(Refusal::new(
            RefusalCode::Usage,
            "desk names use 1-32 chars of a-z 0-9 _ -",
        ))
    }
}

/// One desk the account can reach, as the entitlement endpoint lists it (INK-R29).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeskLink {
    pub desk: String,
    pub adapter: String,
    pub face_url: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub project_id: Option<String>,
    /// Anything else the file holds is kept when it is written again.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// Account profile metadata (no token). One file per account host.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountProfile {
    pub host: String,
    pub account: String,
    /// ISO time the access token expires.
    pub expires_at: String,
    pub desks: Vec<DeskLink>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

/// A legacy per-desk link (INK-R30); its key is in the `SecretStore` under `desk:<name>`.
#[derive(Debug, Clone, PartialEq)]
pub struct LegacyLink {
    pub link: DeskLink,
}

pub fn host_slug(host: &str) -> Result<String, Error> {
    let u = Url::parse(host).map_err(|_| Error::Failed("Invalid URL".to_owned()))?;
    let mut host = u.host_str().unwrap_or_default().to_owned();
    if let Some(port) = u.port() {
        host = format!("{host}:{port}");
    }
    Ok(host
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '.' || c == '-' {
                c
            } else {
                '_'
            }
        })
        .collect())
}

/// A missing or unreadable file, and text that is not the expected JSON, read as nothing.
fn read_json<T: serde::de::DeserializeOwned>(path: &Path) -> Option<T> {
    serde_json::from_slice(&std::fs::read(path).ok()?).ok()
}

fn pretty<T: Serialize>(value: &T) -> Result<String, Error> {
    let mut text = serde_json::to_string_pretty(value).map_err(|e| Error::Failed(e.to_string()))?;
    text.push('\n');
    Ok(text)
}

pub fn profile_path(dir: &Path, slug: &str) -> PathBuf {
    dir.join("accounts").join(format!("{slug}.json"))
}

pub fn save_profile(dir: &Path, profile: &AccountProfile) -> Result<(), Error> {
    let name = format!("{}.json", host_slug(&profile.host)?);
    write_private(&dir.join("accounts"), &name, &pretty(profile)?)?;
    Ok(())
}

pub fn load_profile(dir: &Path, slug: &str) -> Option<AccountProfile> {
    read_json(&profile_path(dir, slug))
}

pub fn current_slug(dir: &Path) -> Option<String> {
    let state: Value = read_json(&dir.join("state.json"))?;
    state.get("current")?.as_str().map(str::to_owned)
}

pub fn set_current(dir: &Path, slug: Option<&str>) -> Result<(), Error> {
    let text = format!("{}\n", serde_json::json!({ "current": slug }));
    write_private(dir, "state.json", &text)?;
    Ok(())
}

/// The names, without `.json`, of the JSON files in `dir`, sorted.
fn json_stems(dir: &Path) -> Vec<String> {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut stems: Vec<String> = entries
        .filter_map(|e| {
            let name = e.ok()?.file_name().into_string().ok()?;
            name.strip_suffix(".json").map(str::to_owned)
        })
        .collect();
    stems.sort();
    stems
}

pub fn list_profiles(dir: &Path) -> Vec<String> {
    json_stems(&dir.join("accounts"))
}

pub fn save_legacy_link(dir: &Path, legacy: &LegacyLink) -> Result<(), Error> {
    assert_desk_name(&legacy.link.desk)?;
    let mut link = legacy.link.clone();
    link.extra.insert("legacy".to_owned(), Value::Bool(true));
    let name = format!("{}.json", link.desk);
    write_private(&dir.join("desks"), &name, &pretty(&link)?)?;
    Ok(())
}

pub fn load_legacy_links(dir: &Path) -> Vec<LegacyLink> {
    let dir = dir.join("desks");
    json_stems(&dir)
        .into_iter()
        .filter(|desk| is_desk_name(desk))
        .filter_map(|desk| {
            let mut value: Map<String, Value> = read_json(&dir.join(format!("{desk}.json")))?;
            value.insert("desk".to_owned(), Value::String(desk));
            value.remove("legacy");
            let link: DeskLink = serde_json::from_value(Value::Object(value)).ok()?;
            (!link.face_url.is_empty() && !link.adapter.is_empty()).then_some(LegacyLink { link })
        })
        .collect()
}

/// Environment variable and configuration file settings of the shared MemNet gateway (INK-R83, INK-R142).
pub const GATEWAY_URL_ENV: &str = "SYSTEMIRAGIAN_GATEWAY_URL";
pub const GATEWAY_TOKEN_ENV: &str = "SYSTEMIRAGIAN_GATEWAY_TOKEN";
/// The file in the configuration directory that may hold `{"gatewayUrl": "..."}`.
pub const CONFIG_FILE: &str = "config.json";
/// The `SecretStore` key of a configured gateway credential (INK-R16). It is never read from `config.json`.
pub const GATEWAY_TOKEN_KEY: &str = "gateway:token";

/// A credential. It is not printable by accident.
#[derive(Clone, PartialEq, Eq)]
pub struct Secret(String);

impl Secret {
    pub fn expose(&self) -> &str {
        &self.0
    }
}

impl std::fmt::Debug for Secret {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("[redacted]")
    }
}

#[derive(Clone, PartialEq, Eq)]
pub struct Gateway {
    /// As configured. Its host still has to pass the allowlist check before anything connects.
    pub url: String,
    pub token: Secret,
}

/// The URL is printed as configured, so any user name or password in it is taken out first.
impl std::fmt::Debug for Gateway {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Gateway")
            .field("url", &scrub(&self.url, &[]))
            .field("token", &self.token)
            .finish()
    }
}

/// INK-R83: the gateway URL and its credential, each from a non-empty environment value, else from the configuration.
/// There is no default, loopback included. Nothing is connected here.
pub fn gateway(env: &Env, dir: &Path, store: &dyn SecretStore) -> Result<Gateway, Error> {
    let set = |name: &str| env.get(name).filter(|v| !v.is_empty()).cloned();
    let configured = || {
        let config: Value = read_json(&dir.join(CONFIG_FILE))?;
        let url = config.get("gatewayUrl")?.as_str()?;
        (!url.is_empty()).then(|| url.to_owned())
    };
    let url = set(GATEWAY_URL_ENV).or_else(configured).ok_or_else(|| {
        Refusal::new(
            RefusalCode::GatewayUrlUnset,
            format!(
                "no MemNet gateway is configured; set {GATEWAY_URL_ENV} or gatewayUrl in {}",
                dir.join(CONFIG_FILE).display()
            ),
        )
    })?;
    let token = match set(GATEWAY_TOKEN_ENV) {
        Some(token) => Some(token),
        None => store.get(GATEWAY_TOKEN_KEY)?.filter(|t| !t.is_empty()),
    };
    let token = token.ok_or_else(|| {
        Refusal::new(
            RefusalCode::GatewayCredentialUnset,
            format!("no MemNet gateway credential is configured; set {GATEWAY_TOKEN_ENV}"),
        )
    })?;
    Ok(Gateway {
        url,
        token: Secret(token),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::rename::testing::{env, recorder, turn};
    use crate::store::FileSecretStore;

    #[test]
    fn plain_http_to_a_non_loopback_host_and_url_credentials_are_refused() {
        for bad in [
            "http://account.example",
            "http://localhost.evil.com",
            "ftp://localhost",
            "nope",
            "https://u:p@desk.example.com/",
            "https://u@desk.example.com/",
            "https://:pw@desk.example.com/",
        ] {
            let refusal = assert_safe_url(bad).unwrap_err();
            assert_eq!(refusal.code, RefusalCode::InsecureUrl, "{bad}");
        }
        for good in [
            "https://account.example",
            "http://localhost:3000",
            "http://127.0.0.1:8080/mcp",
            "http://[::1]:9/",
        ] {
            assert!(assert_safe_url(good).is_ok(), "{good}");
        }
    }

    #[test]
    fn desk_names() {
        for good in ["a", "0", "sys-m_1", &"a".repeat(32)] {
            assert!(assert_desk_name(good).is_ok(), "{good}");
        }
        for bad in ["", "-a", "_a", "A", "a.b", "a/b", &"a".repeat(33)] {
            assert!(assert_desk_name(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn the_directory_variable_wins() {
        let _turn = turn();
        let (say, lines) = recorder();
        let e = env(&[
            ("SYSTEMIRAGIAN_CONFIG_DIR", "/given"),
            ("INKMIRAGIAN_CONFIG_DIR", "/older"),
        ]);
        assert_eq!(config_dir(&e, &say), PathBuf::from("/given"));
        assert!(lines.lock().unwrap().is_empty());
    }

    #[test]
    fn host_slugs() {
        assert_eq!(
            host_slug("https://Account.Example/x").unwrap(),
            "account.example"
        );
        assert_eq!(
            host_slug("http://127.0.0.1:8080").unwrap(),
            "127.0.0.1_8080"
        );
        assert_eq!(host_slug("http://[::1]:9").unwrap(), "___1__9");
        assert_eq!(host_slug("https://a.example:443").unwrap(), "a.example");
    }

    #[test]
    fn profiles_state_and_legacy_links_round_trip() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        assert_eq!(current_slug(dir), None);
        assert!(list_profiles(dir).is_empty() && load_legacy_links(dir).is_empty());

        let node = r#"{"host":"https://a.example","account":"me","expiresAt":"2030-01-01T00:00:00Z","desks":[{"desk":"d","adapter":"sysmledge","faceUrl":"https://f.example/mcp","more":1}],"newer":true}"#;
        let profile: AccountProfile = serde_json::from_str(node).unwrap();
        save_profile(dir, &profile).unwrap();
        assert_eq!(list_profiles(dir), ["a.example"]);
        assert_eq!(load_profile(dir, "a.example"), Some(profile));

        set_current(dir, Some("a.example")).unwrap();
        assert_eq!(current_slug(dir).as_deref(), Some("a.example"));
        set_current(dir, None).unwrap();
        assert_eq!(
            std::fs::read_to_string(dir.join("state.json")).unwrap(),
            "{\"current\":null}\n"
        );

        let link = LegacyLink {
            link: DeskLink {
                desk: "d1".into(),
                adapter: "sysmledge".into(),
                face_url: "https://f.example".into(),
                project_id: None,
                extra: Map::new(),
            },
        };
        save_legacy_link(dir, &link).unwrap();
        assert!(std::fs::read_to_string(dir.join("desks/d1.json"))
            .unwrap()
            .contains("\"legacy\": true"));
        std::fs::write(dir.join("desks/Bad.json"), "{}").unwrap();
        std::fs::write(dir.join("desks/broken.json"), "{").unwrap();
        std::fs::write(
            dir.join("desks/empty.json"),
            r#"{"adapter":"","faceUrl":""}"#,
        )
        .unwrap();
        assert_eq!(load_legacy_links(dir), [link]);
    }

    struct Holds(Result<&'static str, &'static str>);

    impl SecretStore for Holds {
        fn kind(&self) -> crate::store::StoreKind {
            crate::store::StoreKind::Keychain
        }
        fn get(&self, _: &str) -> Result<Option<String>, Error> {
            match self.0 {
                Ok(v) => Ok(Some(v.to_owned())),
                Err(e) => Err(Error::Failed(e.to_owned())),
            }
        }
        fn set(&self, _: &str, _: &str) -> Result<(), Error> {
            unreachable!()
        }
        fn delete(&self, _: &str) -> Result<(), Error> {
            unreachable!()
        }
    }

    #[test]
    fn an_empty_stored_token_is_unset_a_store_error_is_kept_and_debug_hides_url_credentials() {
        let tmp = tempfile::tempdir().unwrap();
        let e = env(&[(GATEWAY_URL_ENV, "https://u:hunter2pw@g.example")]);
        let empty = gateway(&e, tmp.path(), &Holds(Ok(""))).unwrap_err();
        assert_eq!(
            empty.refusal_code(),
            Some(RefusalCode::GatewayCredentialUnset)
        );
        let broken = gateway(&e, tmp.path(), &Holds(Err("locked"))).unwrap_err();
        assert_eq!(broken.to_string(), "locked");
        let held = gateway(&e, tmp.path(), &Holds(Ok("tok-stored"))).unwrap();
        let shown = format!("{held:?}");
        assert!(!shown.contains("hunter2pw") && !shown.contains("tok-stored"));
    }

    #[test]
    fn the_gateway_has_no_default_and_the_environment_wins() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        let store = FileSecretStore::new(dir.join("secrets"));
        let code = |e: &Env| gateway(e, dir, &store).unwrap_err().refusal_code();

        assert_eq!(code(&env(&[])), Some(RefusalCode::GatewayUrlUnset));
        assert_eq!(
            code(&env(&[
                (GATEWAY_URL_ENV, ""),
                (GATEWAY_TOKEN_ENV, "tok-env")
            ])),
            Some(RefusalCode::GatewayUrlUnset)
        );
        std::fs::write(
            dir.join(CONFIG_FILE),
            r#"{"gatewayUrl":"https://g.example","gatewayToken":"ignored-here"}"#,
        )
        .unwrap();
        assert_eq!(code(&env(&[])), Some(RefusalCode::GatewayCredentialUnset));

        store.set(GATEWAY_TOKEN_KEY, "tok-stored").unwrap();
        let from_config = gateway(&env(&[(GATEWAY_TOKEN_ENV, "")]), dir, &store).unwrap();
        assert_eq!(from_config.url, "https://g.example");
        assert_eq!(from_config.token.expose(), "tok-stored");
        assert!(!format!("{from_config:?}").contains("tok-stored"));

        let e = env(&[
            (GATEWAY_URL_ENV, "http://127.0.0.1:1"),
            (GATEWAY_TOKEN_ENV, "tok-env"),
        ]);
        let from_env = gateway(&e, dir, &store).unwrap();
        assert_eq!(from_env.url, "http://127.0.0.1:1");
        assert_eq!(from_env.token.expose(), "tok-env");
    }
}
