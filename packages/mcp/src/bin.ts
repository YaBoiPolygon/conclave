#!/usr/bin/env node
import { startStdioMcpServer } from './server.js';

// Never log to stdout in a stdio MCP server; stdout is strictly JSON-RPC frames.
startStdioMcpServer().catch((err) => {
  process.stderr.write(`[conclave-mcp] fatal: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
