import pino from "pino";
import { recordLog } from "./logBuffer";
import { redactText } from "./redact";

const isProduction = process.env.NODE_ENV === "production";

export const logger = pino({
  level: process.env.LOG_LEVEL ?? "info",
  redact: [
    "req.headers.authorization",
    "req.headers.cookie",
    "req.headers['x-executive-key']",
    "req.headers['x-room-key']",
    "req.headers['x-github-token']",
    "req.body.apiKey",
    "req.body.key",
    "req.body.token",
    "res.headers['set-cookie']",
  ],
  serializers: {
    err(error: Error) {
      const out = pino.stdSerializers.err(error);
      out.message = redactText(out.message ?? "");
      if (out.stack) out.stack = redactText(out.stack);
      return out;
    },
  },
  hooks: {
    // Mirror an allow-listed, redacted summary into the in-memory ring buffer
    // read by GET /api/bridge/logs. Never stores raw objects.
    logMethod(args, method, level) {
      let bindings: Record<string, unknown> | undefined;
      try { bindings = this.bindings() as Record<string, unknown>; } catch { bindings = undefined; }
      recordLog(level, args as unknown[], bindings);
      // Scrub known secret values and token shapes from message strings in normal logs too.
      const safeArgs = (args as unknown[]).map(a => (typeof a === "string" ? redactText(a) : a)) as typeof args;
      return method.apply(this, safeArgs);
    },
  },
  ...(isProduction
    ? {}
    : {
        transport: {
          target: "pino-pretty",
          options: { colorize: true },
        },
      }),
});
