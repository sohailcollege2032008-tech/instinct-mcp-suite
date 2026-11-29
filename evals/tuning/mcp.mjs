/** Minimal stdio MCP client helper for the tuning harness. */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

/**
 * Call one tool on one of our MCP servers.
 * @param {{server: string, tool: string, args?: object, env?: Record<string,string>, timeoutMs?: number}} o
 */
export async function callTool({ server, tool, args = {}, env = {}, timeoutMs = 600_000 }) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [server],
    env: { ...process.env, ...env },
    stderr: "pipe",
  });
  const client = new Client({ name: "instinct-tuner", version: "0.1.0" }, { capabilities: {} });
  await client.connect(transport);
  try {
    const res = await client.callTool({ name: tool, arguments: args }, undefined, { timeout: timeoutMs });
    const text = (res.content ?? []).filter((c) => c.type === "text").map((c) => c.text).join("\n");
    return { isError: Boolean(res.isError), text };
  } finally {
    await client.close();
  }
}

export function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return { raw: text };
  }
}

/** Call a tool on an already-running HTTP MCP server (the Telegram bridge lives here). */
export async function callHttpTool({ url, tool, args = {}, headers = {}, timeoutMs = 60_000 }) {
  const { StreamableHTTPClientTransport } = await import("@modelcontextprotocol/sdk/client/streamableHttp.js");
  const client = new Client({ name: "instinct-tuner-http", version: "0.1.0" }, { capabilities: {} });
  await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } }));
  try {
    const res = await client.callTool({ name: tool, arguments: args }, undefined, { timeout: timeoutMs });
    const text = (res.content ?? []).filter((c) => c.type === "text").map((c) => c.text).join("\n");
    return { isError: Boolean(res.isError), text };
  } finally {
    await client.close();
  }
}
