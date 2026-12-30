# Account service contract (INK-R14, R29)

inkmirage-account is live at https://account.inkmirage.xyz and serves the device authorization grant for
`client_id=inkmiragian`. This page is what the v1 client expects from it, and what the test stub
(`test/helpers.ts`, `stubAccount`) implements. Change this page and the model together if the real service differs.
All calls are https (plain http only to loopback, INK-R22).

| Call | Request | Reply |
|---|---|---|
| `POST /oauth/device_authorization` | form: `client_id=inkmiragian`, `scope=desks` | `device_code`, `user_code`, `verification_uri`, optional `verification_uri_complete`, `expires_in`, `interval` (RFC 8628) |
| `POST /oauth/token` | form: `grant_type=urn:ietf:params:oauth:grant-type:device_code`, `device_code`, `client_id` | 200 `access_token`, `refresh_token`, `expires_in`; or 400 `authorization_pending`, `slow_down`, `expired_token`, `access_denied` |
| `POST /oauth/token` | form: `grant_type=refresh_token`, `refresh_token`, `client_id` | 200 as above; 400 `invalid_grant` |
| `POST /oauth/revoke` | form: `token`, `token_type_hint`, `client_id` | 200 |
| `GET /v1/entitlements` | `Authorization: Bearer <access token>` | 200 `{account, expiresAt?, desks:[{desk, adapter, faceUrl, projectId?}]}`; 401 bad token; 403 no entitlement |

Each desk must accept the account access token as a Bearer token and enforce per-desk entitlement (INK-R29).
Until both exist, use the legacy path: `systemiragian auth login --with-token --desk <name> --face <url>` with the
desk key on stdin (INK-R30).
