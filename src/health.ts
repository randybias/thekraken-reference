/**
 * Minimal HTTP health endpoint for Kubernetes liveness/readiness probes.
 * GET /healthz -> 200 {"status":"ok"} when Slack is connected
 *              -> 503 {"status":"disconnected"} when not connected
 */

import http from 'http';
import { logger } from './logger.js';

const HEALTH_PORT = 3000;

let slackConnected = false;

export function setSlackConnected(connected: boolean): void {
  slackConnected = connected;
}

export function startHealthServer(): void {
  const server = http.createServer((req, res) => {
    if (req.method !== 'GET' || req.url !== '/healthz') {
      res.writeHead(404);
      res.end();
      return;
    }

    if (slackConnected) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok' }));
    } else {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'disconnected' }));
    }
  });

  server.listen(HEALTH_PORT, () => {
    logger.info({ port: HEALTH_PORT }, 'Health server listening');
  });

  server.on('error', (err) => {
    logger.error({ err }, 'Health server error');
  });
}
