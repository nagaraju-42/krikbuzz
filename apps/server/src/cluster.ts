import { fork, type ChildProcess } from 'node:child_process';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './config/env.js';
import { createServerRuntime } from './index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/**
 * Runs 2 separate worker processes (`hub-1` with simulator, `hub-2` without)
 * behind a round-robin HTTP + WebSocket reverse proxy on PORT so both hubs
 * fan out messages over Redis Pub/Sub even inside a single Render container.
 */
async function startCluster() {
  const cfg = loadConfig();
  const publicPort = cfg.port;

  // Without Redis Pub/Sub, two hubs cannot share live socket events — fall back safely to one hub.
  if (!cfg.redisUrl && process.env.ALLOW_CLUSTER_WITHOUT_REDIS !== 'true') {
    const runtime = await createServerRuntime();
    runtime.httpServer.listen(publicPort, '0.0.0.0', () => {
      console.log(
        `[krikbuzz] REDIS_URL not configured — running single-hub server on http://0.0.0.0:${publicPort} (store=${runtime.store.kind})`
      );
    });
    const shutdownSingle = () => {
      void runtime.close().finally(() => process.exit(0));
    };
    process.on('SIGINT', shutdownSingle);
    process.on('SIGTERM', shutdownSingle);
    return;
  }

  const workers = [
    { id: 'hub-1', port: publicPort + 101, simulator: 'true' },
    { id: 'hub-2', port: publicPort + 102, simulator: 'false' },
  ];

  const workerEntry = path.resolve(__dirname, 'index.js');
  const children: ChildProcess[] = [];

  for (const w of workers) {
    const child = fork(workerEntry, [], {
      env: {
        ...process.env,
        PORT: String(w.port),
        INSTANCE_ID: w.id,
        DEMO_SIMULATOR_ENABLED: w.simulator,
        REDIS_FORCE_PUBLISH: process.env.REDIS_FORCE_PUBLISH || 'false',
      },
      stdio: 'inherit',
    });
    children.push(child);
  }

  let cursor = 0;
  const nextWorker = () => {
    const target = workers[cursor % workers.length];
    cursor += 1;
    return target;
  };

  const proxy = http.createServer((req, res) => {
    // Route simulator control calls strictly to hub-1 (the simulator leader) so pause/resume stay consistent.
    const target = req.url?.includes('/simulate') ? workers[0] : nextWorker();
    const upstream = http.request(
      {
        hostname: '127.0.0.1',
        port: target.port,
        path: req.url,
        method: req.method,
        headers: { ...req.headers, 'x-forwarded-host': req.headers.host || '' },
      },
      (upRes) => {
        res.writeHead(upRes.statusCode || 502, {
          ...upRes.headers,
          'x-krikbuzz-instance': target.id,
        });
        upRes.pipe(res);
      }
    );

    upstream.on('error', () => {
      if (!res.headersSent) res.writeHead(502, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: `Worker ${target.id} unavailable` }));
    });

    req.pipe(upstream);
  });

  // Tunnel raw TCP Upgrade handshakes so native /ws works across both workers.
  proxy.on('upgrade', (req, clientSocket, head) => {
    const target = nextWorker();
    const serverSocket = net.connect(target.port, '127.0.0.1', () => {
      const headerLines = [`${req.method} ${req.url} HTTP/${req.httpVersion}`];
      for (const [key, val] of Object.entries(req.headers)) {
        if (val !== undefined) {
          headerLines.push(`${key}: ${Array.isArray(val) ? val.join(', ') : val}`);
        }
      }
      serverSocket.write(`${headerLines.join('\r\n')}\r\n\r\n`);
      if (head.length > 0) serverSocket.write(head);

      clientSocket.pipe(serverSocket);
      serverSocket.pipe(clientSocket);
    });

    serverSocket.on('error', () => clientSocket.destroy());
    clientSocket.on('error', () => serverSocket.destroy());
  });

  proxy.listen(publicPort, '0.0.0.0', () => {
    console.log(
      `[cluster] proxy on :${publicPort} -> ${workers.map((w) => `${w.id}(:${w.port})`).join(', ')}`
    );
  });

  const shutdown = () => {
    proxy.close();
    for (const c of children) c.kill();
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

void startCluster();
