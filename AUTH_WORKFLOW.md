# CHARUSAT E-Gov MCP — Authentication Workflow & Integration Guide

## Overview

CHARUSAT's web portal (`https://support.charusat.edu.in/egov/`) now enforces a **case-sensitive image CAPTCHA** (`Captcha.ashx` + `txtCaptchaInput`) on its ASP.NET login form.

To remain compliant and secure, `charusat-egov-mcp` **does not** attempt OCR, LLM vision solving, or any CAPTCHA-circumvention technique. Instead, it uses a **human-in-the-loop verification checkpoint** and a pluggable `AuthProvider` architecture.

---

## Authentication State Machine

Managed by `AuthStateManager` in `src/scraper/captcha-manager.ts`:

```text
INITIALIZING
   │
   ▼
AUTHENTICATING ──(network / credential failure)──▶ AUTH_FAILED
   │
   ├──(CAPTCHA required)──▶ CAPTCHA_REQUIRED ──(user submits code)──▶ AUTHENTICATING
   │
   └──(verified via frmAppSelection.aspx)──▶ AUTHENTICATED
                                                  │
                                    (redirect to login detected)
                                                  ▼
                                           SESSION_EXPIRED
```

| State | Meaning |
|---|---|
| `INITIALIZING` | Server started; no portal login attempted yet |
| `AUTHENTICATING` | Fetching login form / CAPTCHA or submitting verification |
| `CAPTCHA_REQUIRED` | CAPTCHA image fetched (`Captcha.ashx`); waiting for user input |
| `AUTHENTICATED` | Verified against an actual authenticated dashboard response (`frmAppSelection.aspx`) |
| `SESSION_EXPIRED` | Portal redirected an active request back to the login page |
| `AUTH_FAILED` | Invalid credentials, wrong CAPTCHA, or network failure |

---

## Human-Verification MCP Workflow

1. **Check status (optional):** Call `get_auth_status` to inspect the current `AuthState`.
2. **Request CAPTCHA:** Call `get_login_captcha` (or any portal tool such as `get_profile`, `get_attendance`, `get_fees`, `get_attendance_status`).
   - The server fetches `GET /egov/` (ViewState) and `GET /egov/Captcha.ashx` (CAPTCHA image + `ASP.NET_SessionId`).
   - The MCP tool returns the CAPTCHA image as standard MCP `image` content (`image/jpeg`) so the MCP host displays it directly to the user.
3. **User enters the code:** The user reads the case-sensitive CAPTCHA and calls `submit_captcha` with `{ "captchaCode": "..." }`.
4. **Verified session:** `CharusatScraper` submits the form and verifies authentication by loading `frmAppSelection.aspx` and checking for authenticated dashboard markers (not cookie presence alone).

---

## Security Guarantees

- Credentials (`CHARUSAT_USERNAME`, `CHARUSAT_PASSWORD`) are read from local environment variables only and never hardcoded or logged.
- Passwords, CAPTCHA codes, session cookies, and ViewState tokens are never written to logs or disk.
- Drive paper tools (`search_papers`, `list_branches`) continue to work offline from `drive_index.json` without portal login.

---

## University-Side Integration Requirements (For CAPTCHA-Free Access)

Automated CAPTCHA-free authentication is **not** possible against the public web login form without university authorization. To enable seamless automated access in the future, the following would be required from CHARUSAT IT / E-Governance administration:

1. **Official Student API / OAuth2 / OIDC Endpoint:** A sanctioned read-only REST or GraphQL API with per-student OAuth tokens or scoped API keys.
2. **CAPTCHA-Exempt Service / Integration Policy:** Or an approved institutional integration mechanism for student-authorized academic clients.
3. **Pluggable `AuthProvider`:** Once approved, implement the `AuthProvider` interface in `src/scraper/captcha-manager.ts` and pass it to `new CharusatScraper({ authProvider })`—no changes to `src/tools/student.ts` or parsers are required.
