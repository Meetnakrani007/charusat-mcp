/**
 * src/resources/index.ts — 2 MCP resources (read-only background context).
 */

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { getIndex } from '../drive/scanner.js';
import { BRANCH_PREFIXES } from '../drive/types.js';

export function registerResources(server: McpServer): void {
    // ── charusat://papers-index ──────────────────────────────────────────────
    server.resource(
        "papers-index",
        "charusat://papers-index",
        {
            description: "Full paper index as JSON, organized by type → year → branch. Refreshed via Smart Delta (5×/day).",
            mimeType: "application/json",
        },
        async () => {
            const index = getIndex();
            return {
                contents: [
                    {
                        uri: "charusat://papers-index",
                        mimeType: "application/json",
                        text: JSON.stringify(index, null, 2),
                    },
                ],
            };
        }
    );

    // ── charusat://branches ──────────────────────────────────────────────────
    server.resource(
        "branches",
        "charusat://branches",
        {
            description: "Branch code → full name mapping. Static reference data.",
            mimeType: "application/json",
        },
        async () => {
            return {
                contents: [
                    {
                        uri: "charusat://branches",
                        mimeType: "application/json",
                        text: JSON.stringify(BRANCH_PREFIXES, null, 2),
                    },
                ],
            };
        }
    );
}
