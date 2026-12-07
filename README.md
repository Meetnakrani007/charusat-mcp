# charusat-egov-mcp

An unofficial, enterprise-grade **Model Context Protocol (MCP)** server for **CHARUSAT University's E-Governance portal** and **7,700+ past exam paper archive**. This integration transforms AI clients like **Claude Desktop** and **Cursor** into a personal academic assistant for attendance tracking, leave prediction, fee breakdowns, exam results, and instant past-paper discovery.

**Author:** Meet Nakrani | **University:** Charusat University  
**Repository:** [Meetnakrani007/charusat-mcp](https://github.com/Meetnakrani007/charusat-mcp)

---

## 🌟 Features

This server exposes **11 strictly-typed AI Tools**, **2 MCP Resources**, and **3 Guided Prompts** categorized into four functional domains:

### 1. Authentication & Human Verification
- `get_auth_status`: Inspects the current authentication state (`INITIALIZING`, `AUTHENTICATING`, `CAPTCHA_REQUIRED`, `AUTHENTICATED`, `SESSION_EXPIRED`, `AUTH_FAILED`).
- `get_login_captcha`: Fetches the portal's live CAPTCHA image and displays it directly in your AI client for human verification.
- `submit_captcha`: Completes login with your entered CAPTCHA code and persists a verified session locally for up to **24 hours**.
- `logout`: Clears in-memory cookies and the persisted 24-hour session file so you can re-authenticate or switch accounts.

### 2. Student Academic Analytics
- `get_profile`: Fetches student personal details, enrollment info, and registration/admission dates.
- `get_attendance`: Retrieves subject-wise lecture/lab attendance percentages with **At-Risk Recovery** and **Leave Predictor** calculations (75% threshold).
- `get_attendance_status`: Fetches slot-by-slot Present/Absent timetable status for a given date (`dd/mm/yyyy`).
- `get_fees`: Retrieves semester-wise total, received, scholarship, and pending fee breakdowns.
- `get_result`: Fetches course grades, credits, SGPA, and CGPA for a target semester via the App API.

### 3. Exam Paper Archive & Discovery
- `search_papers`: Instant sub-second search across **7,700+ indexed University & Internal exam papers** by subject, code, branch, or year.
- `list_branches`: Lists all 137 branch prefixes and full names available in the archive.

### 4. MCP Resources & Guided Prompts
- **Resources:** `charusat://papers-index` (full JSON index) and `charusat://branches` (branch prefix mapping).
- **Prompts:** `full_dashboard`, `find_paper`, and `check_low_attendance`.

---

## 🛠️ Tools Summary

For a quick reference, here are all the tools provided by this server:

| Tool | Purpose |
|------|---------|
| `get_auth_status` | Checks current authentication state and pending CAPTCHA status. |
| `get_login_captcha` | Fetches and displays the CHARUSAT portal CAPTCHA image for verification. |
| `submit_captcha` | Submits the user-read CAPTCHA code and activates a 24h verified session. |
| `logout` | Clears local session cookies and persisted 24h session file. |
| `get_profile` | Fetches student profile, enrollment ID, and admission history. |
| `get_attendance` | Retrieves subject-wise attendance % with 75% recovery & leave math. |
| `get_attendance_status` | Fetches slot-by-slot Present/Absent status for a specific date. |
| `get_fees` | Retrieves semester-wise fee breakdown and pending dues. |
| `get_result` | Fetches course grades, SGPA, and CGPA for a given semester. |
| `search_papers` | Searches 7,700+ exam papers by subject, code, branch, or year. |
| `list_branches` | Lists all branch prefixes and names in the paper archive. |

---

## 🔌 Quick Start (No Install Required)

The fastest way to use this server is via `npx`. Add the following to your `claude_desktop_config.json`:

**macOS:** `~/Library/Application Support/Claude/claude_desktop_config.json`  
**Windows:** `%APPDATA%\Claude\claude_desktop_config.json`

```json
{
  "mcpServers": {
    "charusat-egov": {
      "command": "npx",
      "args": ["-y", "charusat-egov-mcp"],
      "env": {
        "CHARUSAT_USERNAME": "your_student_id",
        "CHARUSAT_PASSWORD": "your_password"
      }
    }
  }
}
```

> **Note:** Student credentials stay strictly local in your config and are never bundled, logged, or sent anywhere except CHARUSAT's endpoints. All **7,731+ exam papers** are pre-indexed and work automatically out of the box—no Google Drive API key or folder IDs are needed.

---

## 🔐 CAPTCHA Verification & 24-Hour Session

CHARUSAT's web portal enforces a case-sensitive image CAPTCHA on login. This server uses a compliant **human-in-the-loop** checkpoint (never OCR or automated CAPTCHA bypassing):

1. Ask your AI client to run `get_login_captcha` (or any portal tool like `get_profile`).
2. Your AI client displays the CAPTCHA image directly in the chat.
3. Reply with the exact code (`submit_captcha`) to activate your session.
4. Your verified session is saved locally (`~/.charusat-egov_session.json`, `0600` permissions) for up to **24 hours** across restarts while valid on the portal.

See [AUTH_WORKFLOW.md](./AUTH_WORKFLOW.md) for the full 6-state machine and pluggable `AuthProvider` documentation.

---

## 🛠️ Development

```bash
git clone https://github.com/Meetnakrani007/charusat-mcp.git
cd charusat-mcp
npm install
cp .env.example .env   # Add CHARUSAT_USERNAME and CHARUSAT_PASSWORD
npm run build
npm test
```

- **Main Entry:** `src/index.ts`
- **Compiled Output:** `dist/index.js` (CommonJS)

---

## 📋 License & Disclaimer

**License:** ISC

Please note that the `charusat-egov-mcp` package is provided as-is and is not officially endorsed or supported by CHARUSAT. We have taken care to ensure that the package interacts with the CHARUSAT website in a secure and compliant manner.

By using the `charusat-egov-mcp` package, you acknowledge and agree that you are responsible for any actions taken with your CHARUSAT account, and you use the package at your own risk. We recommend using the package responsibly.

We are not liable for any potential consequences that may arise from using the `charusat-egov-mcp` package, including but not limited to account suspension, data loss, or any other issues related to your CHARUSAT account.

It's important to exercise caution and ensure that you keep your username and password values private and secure.

The only way anyone can access your CHARUSAT account is by your Username and Password, so keep it safe with you. Refrain yourself from sharing it with anyone else.
