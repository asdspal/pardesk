import Fastify from "fastify";
import { randomUUID } from "node:crypto";
import { readFileSync, existsSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import { createDatabase } from "./db/migrate.js";
import { seedFixtureStates } from "./db/fixture.js";
import { getRun, listRuns } from "./db/read-runs.js";
import { requireValidPolicy } from "./config/policy.js";
import { projectAgents } from "./identity/ens.js";

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
};

function errorBody(code, message, requestId, details = {}) {
  return { code, message, request_id: requestId, retryable: false, details };
}

function staticAsset(pathname) {
  const safe = normalize(pathname).replace(/^([/\\])+/, "");
  const file = join("public", safe === "" ? "index.html" : safe);
  if (!file.startsWith("public") || !existsSync(file)) return null;
  return file;
}

export function buildApp(options = {}) {
  const db = options.db ?? createDatabase(options.databasePath ?? ":memory:");
  if (options.seedFixture !== false) seedFixtureStates(db);
  const rateWindows = new Map();
  const app = Fastify({
    logger: options.logger ?? false,
    bodyLimit: 64 * 1024,
    genReqId(request) {
      return request.headers["x-correlation-id"] || randomUUID();
    },
  });

  app.addHook("onRequest", async (request, reply) => {
    reply.header("x-correlation-id", request.id);
    reply.header("x-content-type-options", "nosniff");
    reply.header("referrer-policy", "no-referrer");
    reply.header(
      "content-security-policy",
      "default-src 'self'; connect-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:",
    );
    const now = Date.now();
    const key = request.ip || "local";
    const window = rateWindows.get(key) ?? { start: now, count: 0 };
    if (now - window.start > 60_000) {
      window.start = now;
      window.count = 0;
    }
    window.count += 1;
    rateWindows.set(key, window);
    if (rateWindows.size > 1024) {
      const oldest = rateWindows.keys().next().value;
      rateWindows.delete(oldest);
    }
    if (window.count > 60) {
      return reply
        .code(429)
        .send(
          errorBody(
            "RATE_LIMITED",
            "Request rate cap exceeded for this fixture API.",
            request.id,
          ),
        );
    }
  });

  app.setErrorHandler((error, request, reply) => {
    const status =
      error.statusCode && error.statusCode >= 400 ? error.statusCode : 500;
    reply
      .code(status)
      .send(
        errorBody(
          status === 413
            ? "BODY_TOO_LARGE"
            : status >= 500
              ? "INTERNAL_ERROR"
              : "REQUEST_ERROR",
          status >= 500 ? "Internal fixture API error." : error.message,
          request.id,
        ),
      );
  });

  app.get("/health", async () => ({
    status: "ok",
    live: false,
    service: "pardesk-fixture-api",
  }));

  app.get("/v1/runs", async () => ({
    runs: listRuns(db),
    next_cursor: null,
    source_state: "unavailable",
  }));

  app.get("/v1/runs/latest", async () => {
    const run = listRuns(db)[0];
    if (!run) {
      return {
        state: "empty",
        message: "No run exists in the local projection.",
      };
    }
    return run;
  });

  app.get("/v1/runs/:runId", async (request, reply) => {
    const run = getRun(db, request.params.runId);
    if (!run) {
      return reply
        .code(404)
        .send(errorBody("RUN_NOT_FOUND", "Run not found.", request.id));
    }
    return run;
  });

  app.post("/v1/runs", async (request, reply) =>
    reply
      .code(501)
      .send(
        errorBody(
          "RUN_CREATION_NOT_IMPLEMENTED",
          "Milestone zero exposes read-only fixture runs.",
          request.id,
        ),
      ),
  );

  app.get("/v1/agents", async () => projectAgents(db));

  app.get("/v1/policy", async (request, reply) => {
    try {
      const loaded = requireValidPolicy(
        process.env.PARDESK_POLICY_PATH ||
          "2_system_design/config/policy.example.json",
      );
      return {
        valid: loaded.valid,
        sha256: loaded.sha256,
        policy: loaded.policy,
        source: "committed-read-only-fixture",
      };
    } catch {
      return reply
        .code(500)
        .send(
          errorBody(
            "POLICY_INVALID",
            "Committed policy failed validation.",
            request.id,
          ),
        );
    }
  });

  app.setNotFoundHandler((request, reply) => {
    if (!request.url.startsWith("/v1/") && !request.url.startsWith("/health")) {
      const path =
        request.url === "/" ? "index.html" : request.url.split("?")[0];
      const file = staticAsset(path);
      if (file) {
        return reply
          .type(MIME[extname(file)] || "application/octet-stream")
          .send(readFileSync(file));
      }
      const index = staticAsset("index.html");
      if (index) return reply.type(MIME[".html"]).send(readFileSync(index));
    }
    return reply
      .code(404)
      .send(errorBody("NOT_FOUND", "Route not found.", request.id));
  });

  app.addHook("onClose", async () => {
    db.close();
  });

  return app;
}
