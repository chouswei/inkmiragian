//! Account sign-in (INK-R14 to R17, R29, R30): OAuth 2.0 device authorization, headless token and legacy desk keys,
//! and the desks the caller may reach. Tokens live in the key store and in memory only.

use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use chrono::{DateTime, SecondsFormat, Utc};
use serde::Serialize;
use serde_json::{Map, Value};

use crate::adapters::{ATELIER_KEY_NAME, ATELIER_TICKET_NAME, DATUMLEAF_FACE_URL};
use crate::config::{
    assert_desk_name, assert_safe_url, current_slug, host_slug, list_profiles, load_legacy_links,
    load_profile, profile_path, save_legacy_link, save_profile, set_current, AccountProfile,
    DeskLink, LegacyLink,
};
use crate::errors::{Error, Refusal, RefusalCode};
use crate::rename::Say;
use crate::store::SecretStore;

pub const CLIENT_ID: &str = "inkmiragian";
pub const DEVICE_GRANT: &str = "urn:ietf:params:oauth:grant-type:device_code";
const LOGIN_HINT: &str = "not signed in; run: systemiragian auth login";

pub struct AccountDeps {
    pub dir: PathBuf,
    pub store: Box<dyn SecretStore>,
    pub http: reqwest::Client,
    /// Prompts for the human (user code and URL). Goes to stderr in the CLI, never carries a token.
    pub say: Say,
}

/// The HTTP client the account calls use. Like the Node release it does not read proxy variables.
pub fn http_client() -> Result<reqwest::Client, Error> {
    reqwest::Client::builder()
        .no_proxy()
        .timeout(std::time::Duration::from_secs(60))
        .build()
        .map_err(|_| Error::Failed("the HTTPS client could not be started".to_owned()))
}

struct Tokens {
    access: String,
    refresh: Option<String>,
}

fn refusal(code: RefusalCode, message: impl Into<String>) -> Error {
    Refusal::new(code, message).into()
}

fn fetch_failed<E>(_: E) -> Error {
    Error::Failed("fetch failed".to_owned())
}

fn text(v: Option<&Value>) -> Option<String> {
    v?.as_str().filter(|s| !s.is_empty()).map(str::to_owned)
}

/// `Number(v) || fallback`.
fn number(v: Option<&Value>, fallback: Option<f64>) -> Option<f64> {
    match v {
        Some(Value::Number(n)) => n.as_f64(),
        Some(Value::String(s)) => s.trim().parse().ok(),
        _ => None,
    }
    .filter(|n: &f64| n.is_finite() && *n != 0.0)
    .or(fallback)
}

fn origin(raw: &str) -> Result<String, Error> {
    Ok(assert_safe_url(raw)?.origin().ascii_serialization())
}

async fn post(
    d: &AccountDeps,
    host: &str,
    path: &str,
    body: &[(&str, &str)],
) -> Result<(u16, Map<String, Value>), Error> {
    let form = url::form_urlencoded::Serializer::new(String::new())
        .extend_pairs(body)
        .finish();
    let r = d
        .http
        .post(format!("{}{path}", origin(host)?))
        .header("content-type", "application/x-www-form-urlencoded")
        .header("accept", "application/json")
        .body(form)
        .send()
        .await
        .map_err(fetch_failed)?;
    let status = r.status().as_u16();
    let bytes = r.bytes().await.unwrap_or_default();
    Ok((
        status,
        serde_json::from_slice(&bytes).unwrap_or_else(|_| Map::new()),
    ))
}

fn secret_key(slug: &str) -> String {
    format!("account:{slug}")
}

fn read_tokens(d: &AccountDeps, slug: &str) -> Result<Option<Tokens>, Error> {
    let Some(raw) = d.store.get(&secret_key(slug))? else {
        return Ok(None);
    };
    let Ok(t) = serde_json::from_str::<Value>(&raw) else {
        return Ok(None);
    };
    Ok(text(t.get("accessToken")).map(|access| Tokens {
        access,
        refresh: text(t.get("refreshToken")),
    }))
}

struct Entitlements {
    account: String,
    desks: Vec<DeskLink>,
    expires_at: Option<String>,
}

async fn entitlements(d: &AccountDeps, host: &str, access: &str) -> Result<Entitlements, Error> {
    let r = d
        .http
        .get(format!("{}/v1/entitlements", origin(host)?))
        .header("authorization", format!("Bearer {access}"))
        .header("accept", "application/json")
        .send()
        .await
        .map_err(fetch_failed)?;
    match r.status().as_u16() {
        200 => {}
        401 => {
            return Err(refusal(
                RefusalCode::TokenExpired,
                "the account rejected the token; run: systemiragian auth login",
            ))
        }
        403 => {
            return Err(refusal(
                RefusalCode::EntitlementDenied,
                "the account has no desk entitlement",
            ))
        }
        s => {
            return Err(refusal(
                RefusalCode::NotLoggedIn,
                format!("the account service answered {s}"),
            ))
        }
    }
    let b: Value = serde_json::from_slice(&r.bytes().await.map_err(fetch_failed)?)
        .map_err(|_| Error::Failed("the account service sent an unreadable reply".to_owned()))?;
    let mut desks = Vec::new();
    for x in b
        .get("desks")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        let (Some(desk), Some(face_url)) = (text(x.get("desk")), text(x.get("faceUrl"))) else {
            continue;
        };
        assert_desk_name(&desk)?;
        assert_safe_url(&face_url)?;
        desks.push(DeskLink {
            desk,
            adapter: text(x.get("adapter")).unwrap_or_else(|| "sysmledge".to_owned()),
            face_url,
            project_id: text(x.get("projectId")),
            extra: Map::new(),
        });
    }
    Ok(Entitlements {
        account: text(b.get("account")).unwrap_or_else(|| "unknown".to_owned()),
        desks,
        expires_at: text(b.get("expiresAt")),
    })
}

/// A time as `Date.toISOString` writes it.
fn iso(t: DateTime<Utc>) -> String {
    t.to_rfc3339_opts(SecondsFormat::Millis, true)
}

/// Milliseconds of a stored expiry; None when it cannot be read (then it never compares as passed).
fn millis(at: &str) -> Option<i64> {
    DateTime::parse_from_rfc3339(at)
        .ok()
        .map(|t| t.timestamp_millis())
}

fn passed(at: &str, margin_ms: i64) -> bool {
    millis(at).is_some_and(|t| t - margin_ms <= Utc::now().timestamp_millis())
}

async fn persist(
    d: &AccountDeps,
    host: &str,
    t: Tokens,
    expires_in: Option<f64>,
) -> Result<AccountProfile, Error> {
    let ent = entitlements(d, host, &t.access).await?;
    let expires_at = ent.expires_at.unwrap_or_else(|| {
        let ms = (expires_in.unwrap_or(3600.0) * 1000.0) as i64;
        let delta = chrono::TimeDelta::try_milliseconds(ms).unwrap_or_default();
        iso(Utc::now()
            .checked_add_signed(delta)
            .unwrap_or_else(Utc::now))
    });
    let profile = AccountProfile {
        host: origin(host)?,
        account: ent.account,
        expires_at,
        desks: ent.desks,
        extra: Map::new(),
    };
    let slug = host_slug(host)?;
    // No refreshToken member when there is none, as the Node release stores it.
    let mut tokens = serde_json::json!({ "accessToken": t.access });
    if let Some(refresh) = t.refresh {
        tokens["refreshToken"] = Value::from(refresh);
    }
    d.store.set(&secret_key(&slug), &tokens.to_string())?;
    save_profile(&d.dir, &profile)?;
    set_current(&d.dir, Some(&slug))?;
    Ok(profile)
}

/// INK-R14: device authorization (RFC 8628). Always needs a human browser approval.
pub async fn login(d: &AccountDeps, host_in: &str) -> Result<AccountProfile, Error> {
    let host = origin(host_in)?;
    let (status, da) = post(
        d,
        &host,
        "/oauth/device_authorization",
        &[("client_id", CLIENT_ID), ("scope", "desks")],
    )
    .await?;
    let device_code = text(da.get("device_code"));
    let user_code = text(da.get("user_code"));
    let uri = text(da.get("verification_uri"));
    let (200, Some(device_code), Some(user_code), Some(uri)) =
        (status, device_code, user_code, uri)
    else {
        return Err(refusal(
            RefusalCode::NotLoggedIn,
            format!("the account service did not start a device login (status {status})"),
        ));
    };
    let open = text(da.get("verification_uri_complete")).unwrap_or(uri);
    (d.say)(&format!(
        "To sign in, open {open} and enter the code: {user_code}"
    ));
    let mut interval = number(da.get("interval"), Some(5.0))
        .unwrap_or(5.0)
        .clamp(1.0, 3600.0);
    let expires = number(da.get("expires_in"), Some(600.0))
        .unwrap_or(600.0)
        .clamp(0.0, 86_400.0);
    let deadline = Instant::now() + Duration::from_secs_f64(expires);
    let expired = || {
        refusal(
            RefusalCode::TokenExpired,
            "the device code expired before approval; run login again",
        )
    };
    while Instant::now() < deadline {
        tokio::time::sleep(Duration::from_secs_f64(interval)).await;
        let (status, body) = post(
            d,
            &host,
            "/oauth/token",
            &[
                ("grant_type", DEVICE_GRANT),
                ("device_code", &device_code),
                ("client_id", CLIENT_ID),
            ],
        )
        .await?;
        if status == 200 {
            let Some(access) = text(body.get("access_token")) else {
                return Err(refusal(
                    RefusalCode::NotLoggedIn,
                    "the account service returned no access token",
                ));
            };
            let tokens = Tokens {
                access,
                refresh: text(body.get("refresh_token")),
            };
            return persist(d, &host, tokens, number(body.get("expires_in"), None)).await;
        }
        let err = text(body.get("error"));
        match err.as_deref() {
            Some("authorization_pending") => {}
            Some("slow_down") => interval += 5.0,
            Some("expired_token") => return Err(expired()),
            Some("access_denied") => {
                return Err(refusal(
                    RefusalCode::NotLoggedIn,
                    "the sign-in was denied in the browser",
                ))
            }
            other => {
                let why = other.map_or_else(|| status.to_string(), str::to_owned);
                return Err(refusal(
                    RefusalCode::NotLoggedIn,
                    format!("the account service refused the sign-in ({why})"),
                ));
            }
        }
    }
    Err(expired())
}

/// INK-R15: headless login with an account access token. Nothing is stored when it is rejected.
pub async fn login_with_account_token(
    d: &AccountDeps,
    host_in: &str,
    token: String,
) -> Result<AccountProfile, Error> {
    let tokens = Tokens {
        access: token,
        refresh: None,
    };
    persist(d, &origin(host_in)?, tokens, None).await
}

pub struct DeskKeyLogin<'a> {
    pub desk: &'a str,
    pub adapter: &'a str,
    pub face_url: &'a str,
    pub project_id: Option<&'a str>,
    pub key: &'a str,
}

/// INK-R30: a legacy per-desk key, stored like any token and never exposed.
pub fn login_with_desk_key(d: &AccountDeps, o: &DeskKeyLogin<'_>) -> Result<(), Error> {
    assert_desk_name(o.desk)?;
    assert_safe_url(o.face_url)?;
    if o.key.is_empty() {
        return Err(refusal(RefusalCode::Usage, "the key is empty"));
    }
    d.store.set(&format!("desk:{}", o.desk), o.key)?;
    save_legacy_link(
        &d.dir,
        &LegacyLink {
            link: DeskLink {
                desk: o.desk.to_owned(),
                adapter: o.adapter.to_owned(),
                face_url: o.face_url.to_owned(),
                project_id: o.project_id.filter(|p| !p.is_empty()).map(str::to_owned),
                extra: Map::new(),
            },
        },
    )
}

struct Current {
    slug: String,
    profile: AccountProfile,
    tokens: Tokens,
}

fn current(d: &AccountDeps) -> Result<Option<Current>, Error> {
    let Some(slug) = current_slug(&d.dir).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    let profile = load_profile(&d.dir, &slug);
    let tokens = read_tokens(d, &slug)?;
    Ok(match (profile, tokens) {
        (Some(profile), Some(tokens)) => Some(Current {
            slug,
            profile,
            tokens,
        }),
        _ => None,
    })
}

/// INK-R15: renew the access token with the refresh token.
pub async fn refresh(d: &AccountDeps) -> Result<AccountProfile, Error> {
    let Some(c) = current(d)? else {
        return Err(refusal(RefusalCode::NotLoggedIn, LOGIN_HINT));
    };
    let Some(old) = c.tokens.refresh else {
        return Err(refusal(
            RefusalCode::TokenExpired,
            "no refresh token (headless login); run: systemiragian auth login",
        ));
    };
    let (status, body) = post(
        d,
        &c.profile.host,
        "/oauth/token",
        &[
            ("grant_type", "refresh_token"),
            ("refresh_token", &old),
            ("client_id", CLIENT_ID),
        ],
    )
    .await?;
    let (200, Some(access)) = (status, text(body.get("access_token"))) else {
        return Err(refusal(
            RefusalCode::TokenExpired,
            "the refresh token was rejected; run: systemiragian auth login",
        ));
    };
    let tokens = Tokens {
        access,
        refresh: text(body.get("refresh_token")).or(Some(old)),
    };
    persist(
        d,
        &c.profile.host,
        tokens,
        number(body.get("expires_in"), None),
    )
    .await
}

#[derive(Debug, Serialize)]
pub struct Logout {
    pub revoked: bool,
    pub removed: String,
}

fn remove_file(path: &Path) -> Result<(), Error> {
    match std::fs::remove_file(path) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.into()),
        _ => Ok(()),
    }
}

/// INK-R15: revoke server side, then delete locally. Local deletion happens even when the server is unreachable.
pub async fn logout(d: &AccountDeps, desk: Option<&str>) -> Result<Logout, Error> {
    if let Some(desk) = desk {
        assert_desk_name(desk)?;
        d.store.delete(&format!("desk:{desk}"))?;
        remove_file(&d.dir.join("desks").join(format!("{desk}.json")))?;
        return Ok(Logout {
            revoked: false,
            removed: format!("desk:{desk}"),
        });
    }
    let Some(c) = current(d)? else {
        return Err(refusal(RefusalCode::NotLoggedIn, "not signed in"));
    };
    let mut revoked = true;
    let tokens = [
        (c.tokens.refresh.as_deref(), "refresh_token"),
        (Some(c.tokens.access.as_str()), "access_token"),
    ];
    for (token, hint) in tokens {
        let Some(token) = token else { continue };
        let form = [
            ("token", token),
            ("token_type_hint", hint),
            ("client_id", CLIENT_ID),
        ];
        let done = post(d, &c.profile.host, "/oauth/revoke", &form).await;
        if !matches!(done, Ok((200, _))) {
            revoked = false;
        }
    }
    d.store.delete(&secret_key(&c.slug))?;
    remove_file(&profile_path(&d.dir, &c.slug))?;
    set_current(&d.dir, None)?;
    Ok(Logout {
        revoked,
        removed: c.slug,
    })
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub signed_in: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub host: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub account: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub expires_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub expired: Option<bool>,
    pub desks: Vec<String>,
    pub legacy_desks: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub live: Option<bool>,
}

fn names(desks: &[DeskLink]) -> Vec<String> {
    desks.iter().map(|x| x.desk.clone()).collect()
}

/// INK-R15: account, reachable desks and expiry. Tries the live entitlement list, falls back to the stored one.
pub async fn status(d: &AccountDeps) -> Result<Status, Error> {
    let legacy_desks = load_legacy_links(&d.dir)
        .into_iter()
        .map(|l| l.link.desk)
        .collect();
    let Some(c) = current(d)? else {
        return Ok(Status {
            signed_in: false,
            host: None,
            account: None,
            expires_at: None,
            expired: None,
            desks: Vec::new(),
            legacy_desks,
            live: None,
        });
    };
    // Offline or expired: show the stored list.
    let live = entitlements(d, &c.profile.host, &c.tokens.access)
        .await
        .ok();
    Ok(Status {
        signed_in: true,
        expired: Some(passed(&c.profile.expires_at, 0)),
        desks: names(live.as_ref().map_or(&c.profile.desks, |e| &e.desks)),
        legacy_desks,
        live: Some(live.is_some()),
        host: Some(c.profile.host),
        account: Some(c.profile.account),
        expires_at: Some(c.profile.expires_at),
    })
}

#[derive(Debug, Serialize)]
pub struct Switched {
    pub current: String,
    pub available: Vec<String>,
}

/// INK-R15: change the active account host among the signed-in ones.
pub fn switch_account(d: &AccountDeps, host_in: Option<&str>) -> Result<Switched, Error> {
    let available = list_profiles(&d.dir);
    let Some(host_in) = host_in.filter(|h| !h.is_empty()) else {
        return Ok(Switched {
            current: current_slug(&d.dir).unwrap_or_default(),
            available,
        });
    };
    let slug = host_slug(&origin(host_in)?)?;
    if !available.contains(&slug) {
        return Err(refusal(
            RefusalCode::NotLoggedIn,
            format!("no sign-in for {slug}; run: systemiragian auth login --host {host_in}"),
        ));
    }
    set_current(&d.dir, Some(&slug))?;
    Ok(Switched {
        current: slug,
        available,
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LinkKind {
    Account,
    Legacy,
    Builtin,
}

#[derive(Debug, Clone)]
pub struct KnownDesk {
    pub link: DeskLink,
    pub kind: LinkKind,
    pub signed_in: bool,
}

/// What the adapters need to call one desk: where, and the Bearer secret (held in memory only). No `Debug`.
pub struct ResolvedDesk {
    pub link: DeskLink,
    pub bearer: String,
    pub kind: LinkKind,
}

/// The desks the signed-in account may reach plus legacy links; safe to list (no secret).
pub fn known_desks(d: &AccountDeps) -> Result<Vec<KnownDesk>, Error> {
    let signed_in = current(d)?.is_some();
    let profile = current_slug(&d.dir)
        .filter(|s| !s.is_empty())
        .and_then(|slug| load_profile(&d.dir, &slug));
    let mut out: Vec<KnownDesk> = profile
        .into_iter()
        .flat_map(|p| p.desks)
        .map(|link| KnownDesk {
            link,
            kind: LinkKind::Account,
            signed_in,
        })
        .collect();
    for l in load_legacy_links(&d.dir) {
        if !out.iter().any(|x| x.link.desk == l.link.desk) {
            let signed_in = d.store.get(&format!("desk:{}", l.link.desk))?.is_some();
            out.push(KnownDesk {
                link: l.link,
                kind: LinkKind::Legacy,
                signed_in,
            });
        }
    }
    // INK-R40: Datumleaf is public, so it is reachable by name without a login, unless a desk of that name is known.
    if !out.iter().any(|x| x.link.desk == "datumleaf") {
        out.push(KnownDesk {
            link: DeskLink {
                desk: "datumleaf".to_owned(),
                adapter: "datumleaf".to_owned(),
                face_url: DATUMLEAF_FACE_URL.to_owned(),
                project_id: None,
                extra: Map::new(),
            },
            kind: LinkKind::Builtin,
            signed_in: true,
        });
    }
    Ok(out)
}

pub async fn resolve_desk(
    d: &AccountDeps,
    name: &str,
    force_refresh: bool,
) -> Result<ResolvedDesk, Error> {
    let all = known_desks(d)?;
    let linked = all.iter().any(|x| x.kind != LinkKind::Builtin);
    let no_such = || {
        refusal(
            RefusalCode::NoSuchDesk,
            format!("no linked desk \"{name}\""),
        )
    };
    let Some(hit) = all.into_iter().find(|x| x.link.desk == name) else {
        return Err(if linked {
            no_such()
        } else {
            refusal(RefusalCode::NotLoggedIn, LOGIN_HINT)
        });
    };
    // INK-R40 noCredential: a Datumleaf desk gets no account token, desk key or credential, so none is read.
    if hit.link.adapter == "datumleaf" {
        return Ok(ResolvedDesk {
            link: hit.link,
            bearer: String::new(),
            kind: hit.kind,
        });
    }
    match hit.kind {
        LinkKind::Builtin => Err(no_such()),
        LinkKind::Legacy => {
            let key = d
                .store
                .get(&format!("desk:{name}"))?
                .filter(|k| !k.is_empty());
            let Some(bearer) = key else {
                return Err(refusal(
                    RefusalCode::NotLoggedIn,
                    format!("desk \"{name}\" has no stored key; run: systemiragian auth login --with-token --desk {name}"),
                ));
            };
            Ok(ResolvedDesk {
                link: hit.link,
                bearer,
                kind: LinkKind::Legacy,
            })
        }
        LinkKind::Account => {
            let Some(mut c) = current(d)? else {
                return Err(refusal(RefusalCode::NotLoggedIn, LOGIN_HINT));
            };
            if force_refresh || passed(&c.profile.expires_at, 60_000) {
                if c.tokens.refresh.is_some() {
                    refresh(d).await?;
                    c = current(d)?.ok_or_else(|| refusal(RefusalCode::NotLoggedIn, LOGIN_HINT))?;
                } else if passed(&c.profile.expires_at, 0) {
                    return Err(refusal(
                        RefusalCode::TokenExpired,
                        "the access token expired; run: systemiragian auth login",
                    ));
                }
            }
            Ok(ResolvedDesk {
                link: hit.link,
                bearer: c.tokens.access,
                kind: LinkKind::Account,
            })
        }
    }
}

/// Every secret in play, for scrubbing error text (INK-R17).
pub fn held_secrets(d: &AccountDeps) -> Result<Vec<String>, Error> {
    let mut out = Vec::new();
    if let Some(c) = current(d)? {
        out.push(c.tokens.access);
        out.extend(c.tokens.refresh);
    }
    for l in load_legacy_links(&d.dir) {
        out.extend(d.store.get(&format!("desk:{}", l.link.desk))?);
    }
    Ok(out)
}

/// INK-R136: the access token of the current account, renewed when about to expire; None when not signed in.
pub async fn account_credential(d: &AccountDeps) -> Result<Option<String>, Error> {
    let mut c = current(d)?;
    if let Some(now) = &c {
        if passed(&now.profile.expires_at, 60_000) {
            if now.tokens.refresh.is_some() {
                refresh(d).await?;
                c = current(d)?;
            } else if passed(&now.profile.expires_at, 0) {
                return Ok(None);
            }
        }
    }
    Ok(c.map(|c| c.tokens.access))
}

/// INK-R131: every stored credential, of every signed-in account and linked desk, for exact-value redaction.
pub fn stored_secrets(d: &AccountDeps) -> Result<Vec<String>, Error> {
    let mut out = Vec::new();
    for slug in list_profiles(&d.dir) {
        if let Some(t) = read_tokens(d, &slug)? {
            out.push(t.access);
            out.extend(t.refresh);
        }
    }
    let mut desks = vec![ATELIER_KEY_NAME.to_owned(), ATELIER_TICKET_NAME.to_owned()];
    for l in load_legacy_links(&d.dir) {
        let name = format!("desk:{}", l.link.desk);
        if !desks.contains(&name) {
            desks.push(name);
        }
    }
    for name in desks {
        out.extend(d.store.get(&name)?);
    }
    Ok(out)
}
