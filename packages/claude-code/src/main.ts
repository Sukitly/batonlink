#!/usr/bin/env node
/**
 * The `npx -y @batonlink/claude-code` entry the plugin's `.mcp.json`
 * launches: a stdio MCP server. The only place `process.env` is read (the
 * server factory takes it as a parameter).
 */
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createBatonlinkServer } from "./server.js";

const server = createBatonlinkServer({ env: process.env });
await server.connect(new StdioServerTransport());
