/**
 * @module shutdown.ts
 * @description Orderly stop: background workers, open requests, plugin processes, then the database.
 */

import type { Server } from 'node:http';
import { closeDatabaseAndWait } from './db/client.js';
import { stopAllPluginRuntimes } from './services/plugins/plugin-loader.js';

export async function shutdownServer(server: Server, stops: Array<() => unknown>): Promise<void> {
  for (const stop of stops) stop();
  // Requests in flight finish first: they may still call a plugin or write to the database.
  await new Promise<void>((done) => server.close(() => done()));
  await stopAllPluginRuntimes();
  await closeDatabaseAndWait();
}
