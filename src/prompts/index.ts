/**
 * src/prompts/index.ts — 3 MCP prompts (multi-tool workflows, zero credential arguments).
 */

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

export function registerPrompts(server: McpServer): void {
    // ── full_dashboard ───────────────────────────────────────────────────────
    server.registerPrompt(
        "full_dashboard",
        {
            description: 'Trigger phrase: "Give me my complete overview". Orchestrates get_profile → get_attendance → get_fees to build a full student dashboard.',
        },
        async () => {
            return {
                messages: [
                    {
                        role: "user" as const,
                        content: {
                            type: "text" as const,
                            text: [
                                "Give me my complete student dashboard. Please use these tools in order:",
                                "1. Call get_profile to fetch my personal info and enrollment details.",
                                "2. Call get_attendance to fetch my subject-wise attendance percentages.",
                                "3. Call get_fees to fetch my semester-wise fee breakdown.",
                                "",
                                "Present everything in a clean, organized summary with sections for each category.",
                            ].join("\n"),
                        },
                    },
                ],
            };
        }
    );

    // ── find_paper ───────────────────────────────────────────────────────────
    server.registerPrompt(
        "find_paper",
        {
            description: 'Trigger phrase: "Get me CSE 2024 papers". Orchestrates list_branches → search_papers to find exam papers.',
        },
        async () => {
            return {
                messages: [
                    {
                        role: "user" as const,
                        content: {
                            type: "text" as const,
                            text: [
                                "Help me find past exam papers. Please:",
                                "1. Call list_branches to show me all available branch prefixes.",
                                "2. Ask me which branch, year, and exam type (university/internal) I want.",
                                "3. Call search_papers with my criteria and present the results with clickable Drive links.",
                            ].join("\n"),
                        },
                    },
                ],
            };
        }
    );

    // ── check_low_attendance ─────────────────────────────────────────────────
    server.registerPrompt(
        "check_low_attendance",
        {
            description: 'Trigger phrase: "Am I safe in attendance?". Calls get_attendance, flags subjects below 75%, and computes classes needed to recover.',
        },
        async () => {
            return {
                messages: [
                    {
                        role: "user" as const,
                        content: {
                            type: "text" as const,
                            text: [
                                "Check if I'm safe in attendance. Please:",
                                "1. Call get_attendance to fetch my subject-wise attendance.",
                                "2. Flag any subjects where attendance is BELOW 75%.",
                                "3. For each flagged subject, calculate how many consecutive classes I need to attend to reach 75%.",
                                "   Formula: if I have attended P out of T classes, I need X more where (P+X)/(T+X) >= 0.75.",
                                "4. Present a clear summary: safe subjects ✅ and at-risk subjects ⚠️ with recovery plans.",
                            ].join("\n"),
                        },
                    },
                ],
            };
        }
    );
}
