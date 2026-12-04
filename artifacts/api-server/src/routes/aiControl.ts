import { Router, type IRouter } from "express";
import {
  createToken,
  decideBuildRequest,
  getOwnerState,
  markCommand,
  revokeAllTokens,
  revokeToken,
  setAppStatus,
  updateSettings,
} from "../lib/aiControl";
import { getMcpRoomHistory } from "./councilRoom";

/**
 * Owner-only AI Control endpoints. app.ts mounts these behind the executive
 * key check (requireOwner) and a rate limiter, so every handler here is
 * already authorized.
 */
const router: IRouter = Router();

router.get("/ai-control/state", (_req, res) => {
  res.json(getOwnerState());
});

router.put("/ai-control/settings", (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  updateSettings({ enabled: body.enabled, allowedPermissions: body.allowedPermissions });
  res.json(getOwnerState());
});

router.post("/ai-control/tokens", (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  if (typeof body.councilRoomId === "string" && body.councilRoomId && !getMcpRoomHistory(body.councilRoomId, 1)) {
    res.status(400).json({ error: "That Council room was not found on the server. Open Council and start a live room first." });
    return;
  }
  const result = createToken({
    permissions: body.permissions,
    keepAlive: body.keepAlive,
    label: body.label,
    councilRoomId: body.councilRoomId,
  });
  if ("error" in result) {
    res.status(400).json({ error: result.error });
    return;
  }
  res.status(201).json({ token: result.token, record: result.record });
});

router.post("/ai-control/tokens/revoke-all", (_req, res) => {
  res.json({ revoked: revokeAllTokens() });
});

router.post("/ai-control/tokens/:id/revoke", (req, res) => {
  if (!revokeToken(String(req.params.id))) {
    res.status(404).json({ error: "Token not found." });
    return;
  }
  res.json({ revoked: true });
});

router.post("/ai-control/app-status", (req, res) => {
  setAppStatus(req.body);
  res.json({ saved: true });
});

router.post("/ai-control/commands/:id", (req, res) => {
  const status = (req.body as Record<string, unknown> | undefined)?.status;
  if (status !== "shown" && status !== "dismissed") {
    res.status(400).json({ error: "status must be shown or dismissed." });
    return;
  }
  if (!markCommand(String(req.params.id), status)) {
    res.status(404).json({ error: "Command not found." });
    return;
  }
  res.json({ updated: true });
});

router.post("/ai-control/builds/:id/decision", (req, res) => {
  const decision = (req.body as Record<string, unknown> | undefined)?.decision;
  if (decision !== "approved" && decision !== "declined") {
    res.status(400).json({ error: "decision must be approved or declined." });
    return;
  }
  const request = decideBuildRequest(String(req.params.id), decision);
  if (!request) {
    res.status(404).json({ error: "No pending build request with that id." });
    return;
  }
  // Approval is recorded only. Nothing here starts an EAS build or spends credits.
  res.json({ request, buildStarted: false });
});

export default router;
