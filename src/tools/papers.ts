/**
 * src/tools/papers.ts — search_papers + list_branches tools with rich markdown output.
 */

import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { getIndex, refreshIfStale } from '../drive/scanner.js';
import { PaperEntry, BRANCH_PREFIXES } from '../drive/types.js';

export function registerPaperTools(server: McpServer): void {
    // ── 6. search_papers ─────────────────────────────────────────────────────
    server.registerTool<any, any>(
        "search_papers",
        {
            description: "Search the cached Drive index for past exam papers by subject name, course code, or branch.",
            inputSchema: z.object({
                query: z.string().describe("Search by subject name, course code, or branch prefix"),
                year: z.string().optional().describe("Filter by year (e.g., '2024')"),
                type: z.enum(["university", "internal", "all"]).optional().describe("Filter by exam type (default: all)"),
                branch: z.string().optional().describe("Filter by branch prefix (e.g., 'CE', 'AIML')"),
            }),
        },
        async (args: { query: string; year?: string; type?: string; branch?: string }) => {
            try {
                // Trigger background refresh if stale, but serve immediately
                refreshIfStale();

                const index = getIndex();
                const results = searchPapers(index, args.query, args.year, args.type, args.branch);

                if (results.length === 0) {
                    return { content: [{ type: "text" as const, text: `## 📄 Paper Search: "${args.query}"\n\n_No papers found matching the query._\n\n> 💡 Try a broader search term, different year, or check branch prefix with \`list_branches\`.` }] };
                }

                return { content: [{ type: "text" as const, text: formatPaperResults(results, args.query, args.year, args.type) }] };
            } catch (error: any) {
                return {
                    content: [{ type: "text" as const, text: `Failed to search papers: ${error.message}` }],
                    isError: true,
                };
            }
        }
    );

    // ── 7. list_branches ─────────────────────────────────────────────────────
    server.registerTool<any, any>(
        "list_branches",
        {
            description: "List all known branch prefixes found in the exam paper archive.",
            inputSchema: z.object({}),
        },
        async () => {
            try {
                const index = getIndex();
                const branches = getBranchesFromIndex(index);
                return { content: [{ type: "text" as const, text: formatBranches(branches) }] };
            } catch (error: any) {
                return {
                    content: [{ type: "text" as const, text: `Failed to list branches: ${error.message}` }],
                    isError: true,
                };
            }
        }
    );
}

// ─── Markdown Formatters ────────────────────────────────────────────────────

function formatPaperResults(results: PaperEntry[], query: string, year?: string, type?: string): string {
    const lines: string[] = [];

    lines.push(`## 📄 Paper Search Results`);
    lines.push(``);
    lines.push(`> 🔍 Query: **"${query}"** ${year ? `| Year: **${year}**` : ''} ${type && type !== 'all' ? `| Type: **${type}**` : ''} | Found: **${results.length} papers**`);
    lines.push(``);

    // Group by type and year
    const grouped: Record<string, Record<string, PaperEntry[]>> = {};
    for (const p of results) {
        const t = p.type || 'unknown';
        const y = p.year || 'unknown';
        if (!grouped[t]) grouped[t] = {};
        if (!grouped[t][y]) grouped[t][y] = [];
        grouped[t][y].push(p);
    }

    for (const [examType, years] of Object.entries(grouped)) {
        const icon = examType === 'university' ? '🎓' : '📝';
        lines.push(`### ${icon} ${examType.charAt(0).toUpperCase() + examType.slice(1)} Papers`);
        lines.push(``);

        for (const [yr, papers] of Object.entries(years).sort()) {
            lines.push(`#### 📅 ${yr}`);
            lines.push(``);
            lines.push(`| # | Branch | Code | Subject | Link |`);
            lines.push(`|---|--------|------|---------|------|`);

            papers.forEach((p, i) => {
                const link = p.url ? `[📥 Download](${p.url})` : '—';
                lines.push(`| ${i + 1} | **${p.branch}** | ${p.code} | ${p.name} | ${link} |`);
            });
            lines.push(``);
        }
    }

    return lines.join('\n');
}

function formatBranches(branches: Record<string, string>): string {
    const lines: string[] = [];

    lines.push(`## 🏫 Available Branch Prefixes`);
    lines.push(``);
    lines.push(`> 📚 Total branches in archive: **${Object.keys(branches).length}**`);
    lines.push(``);
    lines.push(`| # | Prefix | Full Name |`);
    lines.push(`|---|--------|-----------|`);

    let i = 1;
    for (const [prefix, name] of Object.entries(branches)) {
        lines.push(`| ${i++} | **${prefix}** | ${name} |`);
    }

    lines.push(``);
    lines.push(`> 💡 Use these prefixes with \`search_papers\` — e.g., search for branch "CE" year "2024".`);

    return lines.join('\n');
}

// ─── Search Logic ───────────────────────────────────────────────────────────

function searchPapers(
    index: { university: Record<string, PaperEntry[]>; internal: Record<string, PaperEntry[]> },
    query: string,
    year?: string,
    type?: string,
    branch?: string,
): PaperEntry[] {
    const q = query.toLowerCase();
    const allPapers: PaperEntry[] = [];

    const types: ('university' | 'internal')[] =
        type === 'university' ? ['university'] :
        type === 'internal' ? ['internal'] :
        ['university', 'internal'];

    for (const t of types) {
        const yearGroup = index[t] || {};
        for (const [yr, papers] of Object.entries(yearGroup)) {
            if (year && yr !== year) continue;
            for (const paper of papers) {
                // Branch filter
                if (branch && paper.branch.toUpperCase() !== branch.toUpperCase()) continue;

                // Query match (subject name, code, or branch)
                const matchesQuery =
                    paper.name.toLowerCase().includes(q) ||
                    paper.code.toLowerCase().includes(q) ||
                    paper.branch.toLowerCase().includes(q);

                if (matchesQuery) {
                    allPapers.push(paper);
                }
            }
        }
    }

    return allPapers;
}

function getBranchesFromIndex(
    index: { university: Record<string, PaperEntry[]>; internal: Record<string, PaperEntry[]> },
): Record<string, string> {
    const found = new Set<string>();

    for (const yearGroup of [index.university, index.internal]) {
        for (const papers of Object.values(yearGroup)) {
            for (const paper of papers) {
                found.add(paper.branch);
            }
        }
    }

    const result: Record<string, string> = {};
    for (const prefix of Array.from(found).sort()) {
        result[prefix] = BRANCH_PREFIXES[prefix] || prefix;
    }
    return result;
}
