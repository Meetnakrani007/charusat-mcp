/**
 * src/tools/student.ts — 5 student data tools (auto-auth via env, no credential args).
 * Outputs rich markdown with color-coded indicators for Claude Desktop.
 */

import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawn } from 'child_process';
import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { CharusatScraper } from '../scraper/client.js';
import {
    MissingCredentialsError,
    CaptchaRequiredError,
    SessionExpiredError,
} from '../scraper/errors.js';

const CRED_ERROR_MSG =
    "CHARUSAT_USERNAME and CHARUSAT_PASSWORD must be set in claude_desktop_config.json env section.";

function errorResult(msg: string) {
    return { content: [{ type: "text" as const, text: msg }], isError: true };
}

function textResult(text: string) {
    return { content: [{ type: "text" as const, text }] };
}

const CAPTCHA_PREVIEW_PATH = path.join(os.tmpdir(), 'charusat-egov-captcha.jpg');

function openCaptchaInViewer(imageBase64: string): boolean {
    try {
        fs.writeFileSync(CAPTCHA_PREVIEW_PATH, Buffer.from(imageBase64, 'base64'), { mode: 0o600 });
        if (process.execArgv.includes('--test') || process.env.NODE_ENV === 'test') {
            return false;
        }
        const cmd =
            process.platform === 'darwin'
                ? 'open'
                : process.platform === 'win32'
                    ? 'cmd'
                    : 'xdg-open';
        const args =
            process.platform === 'win32'
                ? ['/c', 'start', '', CAPTCHA_PREVIEW_PATH]
                : [CAPTCHA_PREVIEW_PATH];
        const child = spawn(cmd, args, { detached: true, stdio: 'ignore' });
        child.unref();
        return true;
    } catch {
        return false;
    }
}

function cleanupCaptchaPreview(): void {
    try {
        if (fs.existsSync(CAPTCHA_PREVIEW_PATH)) fs.unlinkSync(CAPTCHA_PREVIEW_PATH);
    } catch {
        // Ignore cleanup failure
    }
}

function captchaPromptResult(challenge?: { imageBase64: string; mimeType: string }, customNote?: string) {
    const content: any[] = [];
    let openedExternally = false;
    if (challenge?.imageBase64) {
        openedExternally = openCaptchaInViewer(challenge.imageBase64);
        content.push({
            type: "image" as const,
            data: challenge.imageBase64,
            mimeType: challenge.mimeType,
        });
    }
    const whereLine = openedExternally
        ? `**Where to see the CAPTCHA:** It has been opened on your screen (and is also inside the \`charusat-egov\` tool dropdown above).`
        : `**Where to see the CAPTCHA:** Click the \`charusat-egov\` tool dropdown above to view the verification image.`;

    const instructions = [
        `🔐 **CHARUSAT Login Verification**`,
        customNote ? `\n${customNote}` : ``,
        ``,
        whereLine,
        `**How to verify:** Reply in chat with the exact **case-sensitive** code you see (for example: \`Submit CAPTCHA code: EDPJ7\`), and Claude will pass it to \`submit_captcha\`.`,
        ``,
        `> ⏱️ This CAPTCHA expires in **3 minutes**. Once verified, your session stays active for up to **24 hours** without asking again.`,
    ].filter(Boolean).join('\n');

    content.push({
        type: "text" as const,
        text: instructions,
    });
    return { content };
}

function handleScraperError(error: any, actionLabel: string) {
    if (error instanceof MissingCredentialsError) {
        return errorResult(CRED_ERROR_MSG);
    }
    if (error instanceof CaptchaRequiredError) {
        return captchaPromptResult(error.challenge);
    }
    if (error instanceof SessionExpiredError) {
        return textResult(
            `🔄 **Session Expired**\n\nYour CHARUSAT e-Governance session has expired. Ask Claude to run \`get_login_captcha\` to view a new CAPTCHA image, then reply with the code to verify via \`submit_captcha\`.`
        );
    }
    return errorResult(`Failed to ${actionLabel}: ${error?.message || 'Unknown error'}`);
}

// ─── Status Indicator Helpers ───────────────────────────────────────────────

function attendanceIcon(pct: number): string {
    if (pct >= 75) return "🟢";
    if (pct >= 60) return "🟡";
    return "🔴";
}

function gradeIcon(grade: string): string {
    if (grade === "AA") return "🏆";
    if (grade === "AB") return "🌟";
    if (grade === "BB") return "✅";
    if (grade === "BC") return "🟡";
    if (grade === "CC") return "🟠";
    if (grade === "FF" || grade === "F") return "🔴";
    return "📘";
}

function feeIcon(pending: number): string {
    if (pending === 0) return "✅";
    if (pending <= 10000) return "🟡";
    return "🔴";
}

// ─── Markdown Formatters ────────────────────────────────────────────────────

function formatProfile(data: Record<string, string>): string {
    const lines = [
        `## 👤 Student Profile`,
        ``,
        `| Field | Value |`,
        `|-------|-------|`,
        `| 🆔 **Student ID** | ${data.id || '—'} |`,
        `| 👤 **Name** | ${data.displayName || '—'} |`,
        `| 🎂 **Date of Birth** | ${data.birthDate || '—'} |`,
        `| 📍 **Birthplace** | ${data.birthplace || '—'} |`,
        `| 🌍 **Nationality** | ${data.nationality || '—'} |`,
        `| 📝 **Registration Date** | ${data.registrationDate || '—'} |`,
        `| 🎓 **Admission Date** | ${data.admissionDate || '—'} |`,
    ];
    return lines.join('\n');
}

function formatAttendance(data: any): string {
    if (data.error) return `❌ ${data.error}`;

    const lines: string[] = [];
    lines.push(`## 📊 Attendance Report — Semester ${data.semester || '?'}`);
    lines.push(``);

    // Overall Gross
    const lectPct = parseFloat(data.lecture_gross) || 0;
    const labPct = parseFloat(data.lab_gross) || 0;
    lines.push(`### Overall Gross`);
    lines.push(`- ${attendanceIcon(lectPct)} **Lecture:** ${data.lecture_gross} *(Primary criteria for 75% rule)*`);
    lines.push(`- ${attendanceIcon(labPct)} **Lab:** ${data.lab_gross}`);
    lines.push(``);

    // Group subjects by course code (merge LECT + LAB into one row)
    interface CourseRow {
        course: string;
        lect: string;
        lectPct: number;
        lab: string;
        labPct: number;
        lectPresent: number;
        lectTotal: number;
        labPresent: number;
        labTotal: number;
    }
    const courseMap = new Map<string, CourseRow>();

    for (const subj of data.data || []) {
        const pct = parseInt(subj.percentage) || 0;
        const parts = subj.attendance.split('/');
        const present = parseInt(parts[0]) || 0;
        const total = parseInt(parts[1]) || 0;

        if (!courseMap.has(subj.courseCode)) {
            courseMap.set(subj.courseCode, {
                course: subj.courseCode,
                lect: '—', lectPct: -1, lectPresent: 0, lectTotal: 0,
                lab: '—', labPct: -1, labPresent: 0, labTotal: 0,
            });
        }
        const row = courseMap.get(subj.courseCode)!;

        if (subj.classType === 'LECT') {
            row.lect = `${subj.attendance} (${subj.percentage})`;
            row.lectPct = pct;
            row.lectPresent = present;
            row.lectTotal = total;
        } else {
            row.lab = `${subj.attendance} (${subj.percentage})`;
            row.labPct = pct;
            row.labPresent = present;
            row.labTotal = total;
        }
    }

    // Subject Table — Course | Lecture | Lab (like the portal dashboard)
    lines.push(`### Subject-wise Breakdown`);
    lines.push(``);
    lines.push(`| Course | Lecture | Lab |`);
    lines.push(`|--------|--------|-----|`);

    const atRisk: { course: string; type: string; pct: number; present: number; total: number; classesNeeded: number }[] = [];
    const safeLeaves: { course: string; type: string; pct: number; present: number; total: number; maxLeaves: number }[] = [];

    for (const [, row] of courseMap) {
        const lectCell = row.lectPct >= 0 ? `${attendanceIcon(row.lectPct)} ${row.lect}` : '—';
        const labCell = row.labPct >= 0 ? `${attendanceIcon(row.labPct)} ${row.lab}` : '—';
        lines.push(`| **${row.course}** | ${lectCell} | ${labCell} |`);

        // Track at-risk entries (Need to attend)
        if (row.lectPct >= 0 && row.lectPct < 75) {
            const needed = Math.max(0, Math.ceil((0.75 * row.lectTotal - row.lectPresent) / 0.25));
            atRisk.push({ course: row.course, type: 'LECT', pct: row.lectPct, present: row.lectPresent, total: row.lectTotal, classesNeeded: needed });
        }
        if (row.labPct >= 0 && row.labPct < 75) {
            const needed = Math.max(0, Math.ceil((0.75 * row.labTotal - row.labPresent) / 0.25));
            atRisk.push({ course: row.course, type: 'LAB', pct: row.labPct, present: row.labPresent, total: row.labTotal, classesNeeded: needed });
        }

        // Track safe entries (Can afford to miss)
        if (row.lectPct >= 75) {
            // P / (T + L) >= 0.75 => L <= (P / 0.75) - T
            const maxL = Math.floor((row.lectPresent / 0.75) - row.lectTotal);
            if (maxL > 0) safeLeaves.push({ course: row.course, type: 'LECT', pct: row.lectPct, present: row.lectPresent, total: row.lectTotal, maxLeaves: maxL });
        }
        if (row.labPct >= 75) {
            const maxL = Math.floor((row.labPresent / 0.75) - row.labTotal);
            if (maxL > 0) safeLeaves.push({ course: row.course, type: 'LAB', pct: row.labPct, present: row.labPresent, total: row.labTotal, maxLeaves: maxL });
        }
    }

    // Recovery section
    if (atRisk.length > 0) {
        lines.push(``);
        lines.push(`### ⚠️ At-Risk Subjects (Below 75%)`);
        lines.push(``);
        lines.push(`| Course | Type | Current | Need to Attend | Target |`);
        lines.push(`|--------|------|---------|----------------|--------|`);
        for (const s of atRisk) {
            const target = s.total + s.classesNeeded > 0
                ? (((s.present + s.classesNeeded) / (s.total + s.classesNeeded)) * 100).toFixed(1)
                : '—';
            lines.push(`| 🔴 **${s.course}** | ${s.type} | ${s.pct}% | **${s.classesNeeded} classes** | ${target}% |`);
        }
        lines.push(``);
        lines.push(`> 💡 *Formula: If attended P out of T, need X more where (P+X)/(T+X) ≥ 0.75*`);
    } else {
        lines.push(``);
        lines.push(`### ✅ All subjects are at or above 75%! Keep it up! 🎉`);
    }

    // Leave Predictor section
    if (safeLeaves.length > 0) {
        lines.push(``);
        lines.push(`### 🌴 Leave Predictor (Safe to Miss)`);
        lines.push(``);
        lines.push(`| Course | Type | Current | Safe to Bunk | Target |`);
        lines.push(`|--------|------|---------|--------------|--------|`);
        for (const s of safeLeaves) {
            const target = s.total + s.maxLeaves > 0
                ? ((s.present / (s.total + s.maxLeaves)) * 100).toFixed(1)
                : '—';
            lines.push(`| 🟢 **${s.course}** | ${s.type} | ${s.pct}% | **${s.maxLeaves} classes** | ${target}% |`);
        }
        lines.push(``);
        lines.push(`> 💡 *Formula: Max classes you can miss while keeping (Present / (Total + Missed)) ≥ 0.75*`);
    }

    return lines.join('\n');
}

function formatAttendanceStatus(data: any[]): string {
    if (!data || data.length === 0) {
        return `## 📋 Timetable\n\n_No classes scheduled for this date (or it's a holiday/weekend)._`;
    }

    const lines: string[] = [];
    lines.push(`## 📋 Timetable`);
    lines.push(``);
    lines.push(`| Time | Faculty | Course | Status |`);
    lines.push(`|------|---------|--------|--------|`);

    for (const slot of data) {
        const status = slot.status || '—';
        let icon = '⬜';
        if (status === 'P') icon = '🟢 Present';
        else if (status === 'A') icon = '🔴 Absent';
        else if (status === 'NT') icon = '⚪ Not Taken';
        else icon = `⬜ ${status}`;

        const courseDisplay = slot.courseCode && slot.courseName 
            ? `**${slot.courseCode}**<br>_${slot.courseName}_` 
            : slot.courseCode || '—';

        lines.push(`| ${slot.time || '—'} | ${slot.faculty || '—'} | ${courseDisplay} | ${icon} |`);
    }

    return lines.join('\n');
}

function formatFees(data: any[]): string {
    if (!data || data.length === 0) {
        return `## 💰 Fee Details\n\n_No fee data found._`;
    }

    const lines: string[] = [];
    lines.push(`## 💰 Fee Details`);
    lines.push(``);
    lines.push(`| Status | Semester | Total Fees | Received | Scholarship | Pending |`);
    lines.push(`|--------|----------|------------|----------|-------------|---------|`);

    let totalFees = 0, totalReceived = 0, totalScholarship = 0, totalPending = 0;

    for (const row of data) {
        const pending = parseFloat(row.pendingFees) || 0;
        const icon = feeIcon(pending);
        totalFees += parseFloat(row.totalFees) || 0;
        totalReceived += parseFloat(row.receivedFees) || 0;
        totalScholarship += parseFloat(row.scholarshipAmount) || 0;
        totalPending += pending;

        lines.push(`| ${icon} | **Sem ${row.semester}** | ₹${row.totalFees} | ₹${row.receivedFees} | ₹${row.scholarshipAmount} | ₹${row.pendingFees} |`);
    }

    lines.push(`| | **TOTAL** | **₹${totalFees.toFixed(2)}** | **₹${totalReceived.toFixed(2)}** | **₹${totalScholarship.toFixed(2)}** | **₹${totalPending.toFixed(2)}** |`);

    lines.push(``);
    if (totalPending === 0) {
        lines.push(`> ✅ **All fees paid in full!** No pending dues.`);
    } else {
        lines.push(`> ⚠️ **Total pending: ₹${totalPending.toFixed(2)}**`);
    }

    return lines.join('\n');
}

function formatResult(data: any): string {
    if (!data || !data.result) {
        return `## 🎓 University Result\n\n_No result data found for this semester._`;
    }

    const lines: string[] = [];
    const summary = data.summary?.[0] || {};

    lines.push(`## 🎓 University Result — ${summary.examMonthYear || ''}`);
    lines.push(``);

    // Summary card
    const sgpa = parseFloat(summary.sgpa) || 0;
    const cgpa = parseFloat(summary.cgpa) || 0;
    const sgpaIcon = sgpa >= 8 ? '🏆' : sgpa >= 7 ? '🌟' : sgpa >= 6 ? '✅' : '🟡';
    const cgpaIcon = cgpa >= 8 ? '🏆' : cgpa >= 7 ? '🌟' : cgpa >= 6 ? '✅' : '🟡';

    lines.push(`### 📊 Summary`);
    lines.push(`- ${sgpaIcon} **SGPA:** ${summary.sgpa || '—'}`);
    lines.push(`- ${cgpaIcon} **CGPA:** ${summary.cgpa || '—'}`);
    lines.push(`- 📚 **Credits:** ${summary.creditEarned || '—'} / ${summary.totalCredits || '—'}`);
    lines.push(`- ${parseInt(summary.noofbacklog) > 0 ? '🔴' : '✅'} **Backlogs:** ${summary.noofbacklog || '0'}`);
    lines.push(``);

    // Grade table
    lines.push(`### 📝 Course Grades`);
    lines.push(``);
    lines.push(`| Grade | Course | Code | Type | Credits |`);
    lines.push(`|-------|--------|------|------|---------|`);

    for (const course of data.result) {
        const icon = gradeIcon(course.grade);
        lines.push(`| ${icon} **${course.grade}** | ${course.courseName} | ${course.courseCode} | ${course.padagoggy} | ${course.credit} |`);
    }

    return lines.join('\n');
}

// ─── Tool Registration ─────────────────────────────────────────────────────

export function registerStudentTools(server: McpServer, scraper: CharusatScraper): void {
    // ── Auth Checkpoint Tools ───────────────────────────────────────────────
    server.registerTool<any, any>(
        "get_auth_status",
        {
            description: "Check the current CHARUSAT e-Governance authentication state (INITIALIZING, AUTHENTICATING, CAPTCHA_REQUIRED, AUTHENTICATED, SESSION_EXPIRED, AUTH_FAILED).",
            inputSchema: z.object({}),
        },
        async () => {
            const status = scraper.getAuthStatus();
            const lines = [
                `## 🔐 Authentication Status`,
                ``,
                `- **State:** \`${status.state}\``,
                `- **Pending CAPTCHA:** ${status.hasPendingChallenge ? 'Yes' : 'No'}`,
                `- **Authenticated At:** ${status.authenticatedAt ? new Date(status.authenticatedAt).toISOString() : '—'}`,
                `- **Last Error:** ${status.lastError || '—'}`,
            ];
            return textResult(lines.join('\n'));
        }
    );

    server.registerTool<any, any>(
        "get_login_captcha",
        {
            description: "Start CHARUSAT e-Governance login and display the CAPTCHA image to the user for human verification.",
            inputSchema: z.object({}),
        },
        async () => {
            try {
                const challenge = await scraper.initiateLoginChallenge();
                if (!challenge) {
                    return textResult("✅ Authenticated with CHARUSAT e-Governance (no CAPTCHA required by active auth provider).");
                }
                return captchaPromptResult(challenge);
            } catch (error: any) {
                return handleScraperError(error, "start login challenge");
            }
        }
    );

    server.registerTool<any, any>(
        "submit_captcha",
        {
            description: "Complete CHARUSAT e-Governance login using the case-sensitive CAPTCHA code entered by the user.",
            inputSchema: z.object({
                captchaCode: z.string().min(1).describe("The case-sensitive CAPTCHA code read by the user from the verification image."),
            }),
        },
        async (args: { captchaCode: string }) => {
            try {
                await scraper.submitCaptcha(args.captchaCode);
                cleanupCaptchaPreview();
                return textResult("✅ **Authentication verified!** Your CHARUSAT e-Governance session is now active. You can run `get_profile`, `get_attendance`, `get_fees`, and `get_attendance_status`.");
            } catch (error: any) {
                return handleScraperError(error, "verify CAPTCHA");
            }
        }
    );

    server.registerTool<any, any>(
        "logout",
        {
            description: "Clear the active CHARUSAT e-Governance session (in-memory cookies and persisted 24h session file) so you can re-authenticate or switch accounts.",
            inputSchema: z.object({}),
        },
        async () => {
            scraper.logout();
            cleanupCaptchaPreview();
            return textResult("👋 **Logged out.** Cleared your local CHARUSAT session. Run `get_login_captcha` (or any portal tool) when you want to sign in again.");
        }
    );

    // ── 1. get_profile ──────────────────────────────────────────────────────
    server.registerTool<any, any>(
        "get_profile",
        {
            description: "Fetch the student's personal info, enrollment details, and SSC/HSC exam history.",
            inputSchema: z.object({}),
        },
        async () => {
            try {
                const data = await scraper.getProfile();
                return textResult(formatProfile(data));
            } catch (error: any) {
                return handleScraperError(error, "fetch profile");
            }
        }
    );

    // ── 2. get_attendance ────────────────────────────────────────────────────
    server.registerTool<any, any>(
        "get_attendance",
        {
            description: "Fetch subject-wise attendance percentages and lecture/lab gross attendance with color-coded status indicators.",
            inputSchema: z.object({}),
        },
        async () => {
            try {
                const data = await scraper.getAttendance();
                return textResult(formatAttendance(data));
            } catch (error: any) {
                return handleScraperError(error, "fetch attendance");
            }
        }
    );

    // ── 3. get_attendance_status ─────────────────────────────────────────────
    server.registerTool<any, any>(
        "get_attendance_status",
        {
            description: "Fetch slot-by-slot Present/Absent status for a specific date. Sundays auto-adjust to Saturday.",
            inputSchema: z.object({
                date: z.string().optional().describe("Optional date in dd/mm/yyyy format. Defaults to today."),
            }),
        },
        async (args: { date?: string }) => {
            try {
                const data = await scraper.getAttendanceStatus(args.date);
                return textResult(formatAttendanceStatus(data));
            } catch (error: any) {
                return handleScraperError(error, "fetch attendance status");
            }
        }
    );

    // ── 4. get_fees ──────────────────────────────────────────────────────────
    server.registerTool<any, any>(
        "get_fees",
        {
            description: "Fetch semester-wise fee breakdown including total, received, pending, and scholarship amounts.",
            inputSchema: z.object({}),
        },
        async () => {
            try {
                const data = await scraper.getFees();
                return textResult(formatFees(data));
            } catch (error: any) {
                return handleScraperError(error, "fetch fees");
            }
        }
    );

    // ── 5. get_result ────────────────────────────────────────────────────────
    server.registerTool<any, any>(
        "get_result",
        {
            description: "Fetch course grades, SGPA, and CGPA for a specific semester using the App API.",
            inputSchema: z.object({
                semester: z.number().describe("The target semester (e.g., 1, 2, 3)"),
            }),
        },
        async (args: { semester: number }) => {
            try {
                const data = await scraper.getResult(args.semester);
                return textResult(formatResult(data));
            } catch (error: any) {
                return handleScraperError(error, "fetch results");
            }
        }
    );
}
