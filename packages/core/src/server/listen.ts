/**
 * @module listen.ts
 * @description Starts the HTTP server. If the port is busy (or not allowed) and Mayo runs in an
 * interactive terminal, asks for another port and retries; otherwise the error is thrown so the
 * caller can print a clear message.
 */

import type { Server } from 'node:http';
import { createInterface } from 'node:readline/promises';

/** Parses a port typed by the user. Returns null for anything that isn't 1–65535. */
export function parsePort(input: string): number | null {
  const s = input.trim();
  if (!/^\d{1,5}$/.test(s)) return null;
  const n = Number(s);
  return n >= 1 && n <= 65535 ? n : null;
}

function listenOnce(server: Server, port: number, host: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const onError = (err: Error) => {
      server.off('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      server.off('error', onError);
      resolve();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, host);
  });
}

export type AskPort = (message: string) => Promise<string>;

/** Default prompt: only when both stdin and stdout are a terminal. */
export function terminalPrompt(): AskPort | null {
  if (!process.stdin.isTTY || !process.stdout.isTTY) return null;
  return async (message) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    try {
      return await rl.question(message);
    } finally {
      rl.close();
    }
  };
}

/** Listens on `port`; on EADDRINUSE/EACCES asks for another port via `ask` (if given). Returns the port used. */
export async function listenWithPortPrompt(
  server: Server,
  port: number,
  host: string,
  ask: AskPort | null = terminalPrompt()
): Promise<number> {
  let current = port;
  for (;;) {
    try {
      await listenOnce(server, current, host);
      return current;
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (!ask || (code !== 'EADDRINUSE' && code !== 'EACCES')) throw err;
      const reason = code === 'EADDRINUSE' ? 'is already in use' : 'is not allowed (use a port above 1024)';
      let next: number | null = null;
      while (next === null) {
        const answer = await ask(`Port ${current} ${reason}. Enter another port (1-65535), or press Enter to quit: `);
        if (!answer.trim()) throw err;
        next = parsePort(answer);
      }
      current = next;
    }
  }
}
