#!/usr/bin/env node
/**
 * src/index.ts — CHARUSAT E-Gov MCP v4 bootstrap.
 *
 * Thin entry point: creates the server, registers all primitives,
 * starts the Drive scanner, and connects via StdioServerTransport.
 */

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { loadEnv } from './env.js';
import { CharusatScraper } from './scraper/client.js';
import { registerStudentTools } from './tools/student.js';
import { registerPaperTools } from './tools/papers.js';
import { registerResources } from './resources/index.js';
import { registerPrompts } from './prompts/index.js';
import { startBackgroundSync } from './drive/scanner.js';

// 1. Validate environment
loadEnv();

// 2. Create MCP server
const server = new McpServer({
    name: "charusat-egov-mcp",
    version: "4.0.2",
});

// 3. Create shared scraper instance (session lives in memory)
const scraper = new CharusatScraper();

// 4. Register all MCP primitives
registerStudentTools(server, scraper);
registerPaperTools(server);
registerResources(server);
registerPrompts(server);

// 5. Start
(async () => {
    // Start Drive background sync (non-blocking)
    startBackgroundSync();

    // Connect MCP transport
    const transport = new StdioServerTransport();
    await server.connect(transport);
    process.stderr.write("🚀 CHARUSAT E-Gov MCP v4 Server is running on Stdio!\n");
})();