import { Router, type IRouter, type Request, type Response } from "express";
import { NodeStreamableHTTPServerTransport } from "@modelcontextprotocol/node";
import { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import {
  getMcpRoomHistory,
  getRoomIdFromMcpToken,
  postMcpRoomMessage,
} from "./councilRoom";
import {
  AI_CONTROL_TABS,
  authorizeTool,
  getTokenCouncilRoom,
  isAiControlToken,
  permissionSummary,
  queueBuildRequest,
  queueCommand,
  readStatus,
  recordUnauthenticated,
  resolveToken,
  describeUrlForAudit,
  validateInjectedUrl,
  validateRepoUrl,
  type AiControlPermission,
} from "../lib/aiControl";

const router: IRouter = Router();
const callsPerMinute = new Map<string, { startedAt: number; count: number }>();
const MAX_CALLS_PER_MINUTE = 60;
const MAX_SOURCE_LENGTH = 75_000;

const roomMessageSchema = z.object({
  id: z.string(),
  role: z.enum(["user", "ai", "system"]),
  participantName: z.string().optional(),
  participantColor: z.string().optional(),
  content: z.string(),
  timestamp: z.string(),
});

const diagnosticsSchema = z.object({
  line: z.number(),
  col: z.number(),
  code: z.string(),
  message: z.string(),
  severity: z.enum(["error", "warning"]),
});

const sourceCheckResultSchema = z.object({
  pass: z.boolean(),
  verdict: z.enum(["CLEAN", "ERRORS", "WARNINGS_ONLY"]),
  errors: z.array(diagnosticsSchema),
  summary: z.string(),
  rawOutput: z.string(),
  durationMs: z.number(),
});

function readBearerToken(req: Request): string {
  return req.header("authorization")?.match(/^Bearer\s+(\S+)$/i)?.[1] ?? "";
}

function allowRequest(roomId: string): boolean {
  const now = Date.now();
  const current = callsPerMinute.get(roomId);
  if (!current || now - current.startedAt >= 60_000) {
    callsPerMinute.set(roomId, { startedAt: now, count: 1 });
    for (const [key, entry] of callsPerMinute) {
      if (now - entry.startedAt >= 60_000) callsPerMinute.delete(key);
    }
    return true;
  }
  if (current.count >= MAX_CALLS_PER_MINUTE) return false;
  current.count += 1;
  return true;
}

function textResult(text: string, isError = false) {
  return { content: [{ type: "text" as const, text }], isError };
}

function createRoomMcpServer(roomId: string): McpServer {
  const server = new McpServer({
    name: "middlemain-council",
    version: "1.0.0",
  });

  server.registerTool(
    "middlemain_council_history",
    {
      description:
        "Read recent messages from the one Middlemain Council room authorized by this connector. The room can also be read by anyone who has its separate share link.",
      inputSchema: z.object({
        limit: z
          .number()
          .int()
          .min(1)
          .max(50)
          .optional()
          .describe("How many recent messages to return (1–50; defaults to 20)."),
      }).shape,
      outputSchema: z.object({
        roomName: z.string(),
        messages: z.array(roomMessageSchema),
      }).shape,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ limit }) => {
      const history = getMcpRoomHistory(roomId, limit ?? 20);
      if (!history) return textResult("This Council room no longer exists.", true);
      const output = { roomName: history.name, messages: history.messages };
      return {
        content: [{ type: "text", text: JSON.stringify(output) }],
        structuredContent: output,
      };
    },
  );

  server.registerTool(
    "middlemain_send_council_message",
    {
      description:
        "Post a response to this Middlemain Council room under a display name you choose. The message appears to everyone with the room's share link.",
      inputSchema: z.object({
        name: z.string().trim().min(1).max(40).describe("Your display name in the Council."),
        message: z
          .string()
          .trim()
          .min(1)
          .max(8_000)
          .describe("The response to add to the shared Council conversation."),
      }).shape,
      outputSchema: z.object({
        sent: z.boolean(),
        participantName: z.string(),
        messageId: z.string(),
      }).shape,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ name, message }) => {
      const posted = postMcpRoomMessage(roomId, name, message);
      if (!posted) return textResult("This Council room no longer exists.", true);
      const output = {
        sent: true,
        participantName: name,
        messageId: posted.id,
      };
      return {
        content: [{ type: "text", text: JSON.stringify(output) }],
        structuredContent: output,
      };
    },
  );

  server.registerTool(
    "middlemain_check_source",
    {
      description:
        "Run an isolated TypeScript/TSX/JavaScript static check on pasted source. The check does not execute code, fetch repositories, install packages, or start an EAS build. The source text is sent to Grok as part of its tool call.",
      inputSchema: z.object({
        code: z
          .string()
          .min(1)
          .max(MAX_SOURCE_LENGTH)
          .refine(
            (value) => !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value),
            "Source contains unsupported control characters.",
          )
          .describe("A single source file to check (up to 75,000 characters)."),
        mode: z
          .enum(["expo", "typescript", "javascript", "general"])
          .default("typescript")
          .describe("Use expo for React Native TSX, javascript for JS/JSX, or general for browser TypeScript/TSX."),
      }).shape,
      outputSchema: sourceCheckResultSchema.shape,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ code, mode }) => {
      if (Buffer.byteLength(code, "utf8") > 300_000) {
        return textResult("Source is too large. Use a single file up to 300 KB.", true);
      }

      const port = Number(process.env.PORT);
      if (!Number.isInteger(port) || port <= 0) {
        return textResult("The local source-check service is not configured.", true);
      }

      try {
        const response = await fetch(`http://127.0.0.1:${port}/api/debug/typecheck`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ code, mode }),
          signal: AbortSignal.timeout(35_000),
        });
        const payload = (await response.json()) as unknown;
        if (!response.ok) {
          const message =
            typeof payload === "object" &&
            payload !== null &&
            "error" in payload &&
            typeof payload.error === "string"
              ? payload.error
              : `Source check returned HTTP ${response.status}.`;
          return textResult(message, true);
        }
        const output = sourceCheckResultSchema.parse(payload);
        return {
          content: [{ type: "text", text: JSON.stringify(output) }],
          structuredContent: output,
        };
      } catch {
        return textResult(
          "The source check could not complete. Retry after the local debug service is available.",
          true,
        );
      }
    },
  );

  return server;
}

const TAB_LABELS: Record<(typeof AI_CONTROL_TABS)[number], string> = {
  connect: "Connect",
  grok_chat: "Grok Chat (Bridge)",
  builds: "Builds (Debug)",
  logs: "Logs (AI Control activity)",
};

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const QUEUES = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };

function jsonResult(output: Record<string, unknown>) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(output) }],
    structuredContent: output,
  };
}

/**
 * AI Control tools for an owner-issued mmai_ token. Every tool re-checks the
 * server kill switch, the in-app enable toggle, the in-app permission and the
 * token's own scope at call time, and audits what was requested and whether
 * it was allowed or denied.
 */
function createAiControlMcpServer(tokenId: string, tokenLabel: string): McpServer {
  const server = new McpServer({
    name: "middlemain-ai-control",
    version: "1.0.0",
  });

  const gate = (tool: string, permission: AiControlPermission, request: string) => {
    const denied = authorizeTool(tokenId, tool, permission, request);
    return denied ? textResult(`Not allowed: ${denied} ${JSON.stringify(permissionSummary(tokenId))}`, true) : null;
  };

  server.registerTool(
    "read_status",
    {
      description:
        "Read Middlemain connection status, what this connector is allowed to do, and recent AI Control activity. Never includes API keys, tokens, or chat contents. Needs the 'Read connection status and logs' permission.",
      inputSchema: z.object({}).shape,
      annotations: READ_ONLY,
    },
    async () => {
      const denied = gate("read_status", "read_status", "read_status()");
      if (denied) return denied;
      return jsonResult({ ...readStatus(), allowed: permissionSummary(tokenId) });
    },
  );

  server.registerTool(
    "open_tab",
    {
      description:
        "Ask the Middlemain app to open a tab. The app shows the request and the owner taps Open. Needs the 'Open tabs' permission.",
      inputSchema: z.object({
        name: z.enum(AI_CONTROL_TABS).describe("connect, grok_chat, builds, or logs."),
      }).shape,
      annotations: QUEUES,
    },
    async ({ name }) => {
      const denied = gate("open_tab", "open_tabs", `open_tab(${name})`);
      if (denied) return denied;
      const command = queueCommand(tokenId, { type: "open_tab", tab: name });
      return jsonResult({ queued: true, commandId: command.id, tab: TAB_LABELS[name] });
    },
  );

  server.registerTool(
    "trigger_build",
    {
      description:
        "Request a TestFlight/IPA (ios) or APK (android) build. This only creates a pending request; nothing builds until the owner approves it in the app. Needs the 'Trigger builds' permission.",
      inputSchema: z.object({
        target: z.enum(["ios", "android"]).describe("ios for TestFlight/IPA, android for APK."),
        note: z.string().trim().max(500).optional().describe("Optional reason shown to the owner."),
      }).shape,
      annotations: QUEUES,
    },
    async ({ target, note }) => {
      const denied = gate("trigger_build", "trigger_builds", `trigger_build(${target})`);
      if (denied) return denied;
      const request = queueBuildRequest(tokenId, target, note ?? "");
      return jsonResult({ requestId: request.id, status: "pending_owner_approval", buildStarted: false });
    },
  );

  server.registerTool(
    "inject_url",
    {
      description:
        "Send an https link to the Middlemain app. The owner sees it and chooses to open, copy, or dismiss it. Needs the 'Inject URLs or repo links' permission.",
      inputSchema: z.object({
        url: z.string().min(8).max(2_000).describe("An https:// URL."),
      }).shape,
      annotations: QUEUES,
    },
    async ({ url }) => {
      const denied = gate("inject_url", "inject_urls", `inject_url(${describeUrlForAudit(url)})`);
      if (denied) return denied;
      const safe = validateInjectedUrl(url);
      if (!safe) return textResult("Only plain https:// links without embedded credentials are accepted.", true);
      const command = queueCommand(tokenId, { type: "inject_url", url: safe });
      return jsonResult({ queued: true, commandId: command.id });
    },
  );

  server.registerTool(
    "inject_repo",
    {
      description:
        "Send a repository link (GitHub, GitLab, Bitbucket, or Codeberg; https://host/owner/repo) to the Middlemain app for the owner to open in Debug or copy. Needs the 'Inject URLs or repo links' permission.",
      inputSchema: z.object({
        url: z.string().min(8).max(2_000).describe("https://github.com/owner/repo or similar."),
      }).shape,
      annotations: QUEUES,
    },
    async ({ url }) => {
      const denied = gate("inject_repo", "inject_urls", `inject_repo(${describeUrlForAudit(url)})`);
      if (denied) return denied;
      const safe = validateRepoUrl(url);
      if (!safe) return textResult("Only https repository links on GitHub, GitLab, Bitbucket, or Codeberg are accepted.", true);
      const command = queueCommand(tokenId, { type: "inject_repo", url: safe });
      return jsonResult({ queued: true, commandId: command.id });
    },
  );

  server.registerTool(
    "council_post",
    {
      description:
        "Post a message in the Council room the owner linked to this token, under the connector's name. Needs the 'Post in Council rooms' permission.",
      inputSchema: z.object({
        message: z.string().trim().min(1).max(8_000),
      }).shape,
      annotations: QUEUES,
    },
    async ({ message }) => {
      const denied = gate("council_post", "post_council", `council_post(${message.length} chars)`);
      if (denied) return denied;
      const roomId = getTokenCouncilRoom(tokenId);
      if (!roomId) return textResult("No Council room is linked to this token. Ask the owner to link one.", true);
      const posted = postMcpRoomMessage(roomId, tokenLabel, message);
      if (!posted) return textResult("The linked Council room no longer exists.", true);
      return jsonResult({ sent: true, participantName: tokenLabel, messageId: posted.id });
    },
  );

  return server;
}

router.post("/mcp", async (req: Request, res: Response): Promise<void> => {
  const bearer = readBearerToken(req);
  if (isAiControlToken(bearer)) {
    const token = resolveToken(bearer);
    if (!token) {
      recordUnauthenticated("connect");
      res.setHeader("WWW-Authenticate", 'Bearer realm="Middlemain AI Control"');
      res.status(401).json({ error: "This AI Control token is invalid, revoked, or expired." });
      return;
    }
    if (!allowRequest(`ai:${token.id}`)) {
      res.setHeader("Retry-After", "60");
      res.status(429).json({ error: "Connector request limit reached; retry in one minute." });
      return;
    }
    const server = createAiControlMcpServer(token.id, token.label);
    const transport = new NodeStreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
    return;
  }

  const roomId = getRoomIdFromMcpToken(bearer);
  if (!roomId) {
    res.setHeader("WWW-Authenticate", 'Bearer realm="Middlemain Council MCP"');
    res.status(401).json({ error: "A valid room-scoped Bearer token is required." });
    return;
  }
  if (!allowRequest(roomId)) {
    res.setHeader("Retry-After", "60");
    res.status(429).json({ error: "Connector request limit reached; retry in one minute." });
    return;
  }

  const server = createRoomMcpServer(roomId);
  const transport = new NodeStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
  });
  await server.connect(transport);
  await transport.handleRequest(req, res, req.body);
});

export default router;
