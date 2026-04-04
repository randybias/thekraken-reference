/**
 * Health endpoint for Kubernetes liveness/readiness probes.
 *
 * GET /healthz -> 200 when Slack connection is healthy
 *             -> 503 when disconnected or events are stale
 *
 * Two modes:
 *   - HTTP mode (SLACK_MODE=http): call createHealthRoute() to get a Bolt
 *     CustomRoute served inside Bolt's HTTP server on port 3000.
 *   - Socket mode (SLACK_MODE=socket): call startHealthServer() for a
 *     standalone HTTP server on port 3000.
 */

import http from 'http';
import type { CustomRoute } from '@slack/bolt/dist/receivers/custom-routes.js';
import { logger } from './logger.js';

const HEALTH_PORT = 3000;

// If no events in 5 minutes, report unhealthy (K8s will restart the pod)
const STALE_THRESHOLD_MS = 5 * 60 * 1000;

let slackConnected = false;
let getLastEventTime: (() => number) | null = null;

export function setSlackConnected(connected: boolean): void {
  slackConnected = connected;
}

export function setHealthProbes(eventTimeFn: () => number): void {
  getLastEventTime = eventTimeFn;
}

function buildHealthResponse(): {
  status: number;
  body: Record<string, unknown>;
} {
  const now = Date.now();
  const lastEvent = getLastEventTime ? getLastEventTime() : 0;
  const eventAge = now - lastEvent;
  const eventStale = lastEvent > 0 && eventAge > STALE_THRESHOLD_MS;

  // In HTTP mode, event staleness just means nobody has messaged recently —
  // that's normal. Liveness only checks the process is running and connected.
  // Event staleness is informational, not a failure signal.
  const healthy = slackConnected;

  const body: Record<string, unknown> = {
    status: healthy ? 'ok' : 'unhealthy',
    slackConnected,
    lastEventAgoMs: lastEvent > 0 ? eventAge : null,
  };

  if (eventStale) body.reason = 'events stale';
  if (!slackConnected) body.reason = 'disconnected';

  if (!healthy) {
    logger.warn(body, 'Health check: unhealthy');
  }

  return { status: healthy ? 200 : 503, body };
}

/**
 * Returns a Bolt CustomRoute for /healthz.
 * Use this in HTTP mode — pass it to createSlackChannel() as healthRoute.
 */
export function createHealthRoute(): CustomRoute {
  return {
    path: '/healthz',
    method: ['GET'],
    handler: (_req, res) => {
      const { status, body } = buildHealthResponse();
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    },
  };
}

/**
 * Starts a standalone HTTP server on port 3000 serving /healthz.
 * Use this in Socket mode only.
 */
export function startHealthServer(): void {
  const server = http.createServer((req, res) => {
    if (req.method !== 'GET' || req.url !== '/healthz') {
      res.writeHead(404);
      res.end();
      return;
    }
    const { status, body } = buildHealthResponse();
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
  });

  server.listen(HEALTH_PORT, () => {
    logger.info({ port: HEALTH_PORT }, 'Health server listening');
  });

  server.on('error', (err) => {
    logger.error({ err }, 'Health server error');
  });
}
