/**
 * @module services/email/mailer.ts
 * @description Zero-dependency SMTP mailer (node:net / node:tls) for password resets,
 * invitations and notifications.
 *
 * - Port 465 → implicit TLS; otherwise STARTTLS when the server offers it.
 * - Credentials are never sent over an unencrypted connection to a non-local host.
 * - Bodies are base64-encoded (no dot-stuffing edge cases); headers reject CR/LF (no injection).
 * - Without SMTP_HOST, sendMail() logs and returns { sent: false } so callers degrade gracefully.
 */

import { fireHook } from '../plugins/core-hooks.js';
import { pluginEngine } from '../plugins/plugin-engine.js';
import { sanitizeEmailHtml } from './email-html.js';
import net from 'node:net';
import tls from 'node:tls';
import { randomBytes } from 'node:crypto';
import { getEnvConfig } from '../../config/env.js';
import { createLogger } from '../../logger.js';

const logger = createLogger().child({ module: 'mailer' });

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  /** Optional HTML part, sent as multipart/alternative next to `text`. Callers must pass sanitised HTML. */
  html?: string;
  /** Where an answer should go, when that is not the site (a visitor's address). An address that is not valid is left out. */
  replyTo?: string;
}

export interface MailResult {
  sent: boolean;
  reason?: 'not_configured' | 'error';
  error?: string;
}

export interface SmtpConfig {
  host: string;
  port: number;
  user: string;
  pass: string;
  from: string;
  /** Allow AUTH over plain text to non-local hosts (never by default). */
  allowInsecureAuth?: boolean;
  timeoutMs?: number;
}

type Transport = (msg: MailMessage) => Promise<MailResult>;
let transportOverride: Transport | null = null;

/** Replace the transport (tests, or a future provider API). Pass null to restore SMTP. */
export function setMailTransport(transport: Transport | null): void {
  transportOverride = transport;
}

export function isEmailConfigured(): boolean {
  return Boolean(transportOverride) || Boolean(getEnvConfig().SMTP_HOST);
}

const HEADER_UNSAFE = /[\r\n]/;
const EMAIL_RE = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;

function encodeHeader(value: string): string {
  // RFC 2047 encoded-word for non-ASCII subjects/names.
  if (/^[\x20-\x7e]*$/.test(value)) return value;
  // One encoded word holds at most 75 characters, so a long value becomes several on folded lines, never splitting a character.
  const words: string[] = [''];
  for (const char of value) {
    if (Buffer.byteLength(words[words.length - 1] + char, 'utf8') > 45) words.push('');
    words[words.length - 1] += char;
  }
  return words.map((w) => `=?UTF-8?B?${Buffer.from(w, 'utf8').toString('base64')}?=`).join('\r\n ');
}

export function buildMimeMessage(from: string, msg: MailMessage, now: Date = new Date()): string {
  for (const v of [from, msg.to, msg.subject]) {
    if (HEADER_UNSAFE.test(v)) throw new Error('Email header contains a line break.');
  }
  if (!EMAIL_RE.test(msg.to)) throw new Error('Invalid recipient address.');
  const domain = from.split('@')[1]?.replace(/[>\s]/g, '') || 'localhost';
  const encode = (value: string): string =>
    Buffer.from(value.replace(/\r?\n/g, '\r\n'), 'utf8')
      .toString('base64')
      .replace(/.{1,76}/g, '$&\r\n');
  const headers = [
    `From: ${from}`,
    `To: ${msg.to}`,
    ...(msg.replyTo && EMAIL_RE.test(msg.replyTo) ? [`Reply-To: ${msg.replyTo}`] : []),
    `Subject: ${encodeHeader(msg.subject)}`,
    `Date: ${now.toUTCString()}`,
    `Message-ID: <${randomBytes(12).toString('hex')}@${domain}>`,
    'MIME-Version: 1.0',
  ];
  if (!msg.html) {
    return [...headers, 'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: base64', '', encode(msg.text)].join('\r\n');
  }
  // Base64 parts can never contain the random boundary.
  const boundary = `mayo-${randomBytes(12).toString('hex')}`;
  return [
    ...headers,
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: base64',
    '',
    encode(msg.text),
    `--${boundary}`,
    'Content-Type: text/html; charset=utf-8',
    'Content-Transfer-Encoding: base64',
    '',
    encode(msg.html),
    `--${boundary}--`,
    '',
  ].join('\r\n');
}

function isLocalHost(host: string): boolean {
  return host === 'localhost' || host === '127.0.0.1' || host === '::1';
}

/** Minimal SMTP client: EHLO, optional STARTTLS, optional AUTH PLAIN, MAIL/RCPT/DATA, QUIT. */
export async function smtpSend(config: SmtpConfig, msg: MailMessage): Promise<void> {
  const timeoutMs = config.timeoutMs ?? 15_000;
  const implicitTls = config.port === 465;
  const fromAddress = (config.from.match(/<([^>]+)>/)?.[1] ?? config.from).trim();
  const data = buildMimeMessage(config.from, msg);

  let socket: net.Socket = implicitTls
    ? tls.connect({ host: config.host, port: config.port, servername: config.host })
    : net.connect({ host: config.host, port: config.port });
  let encrypted = implicitTls;
  let buffer = '';
  let waiter: ((line: string) => void) | null = null;
  let failure: Error | null = null;

  const attach = (s: net.Socket) => {
    s.setTimeout(timeoutMs, () => s.destroy(new Error('SMTP connection timed out.')));
    s.on('data', (chunk: Buffer) => {
      buffer += chunk.toString('utf8');
      // A complete reply ends with a line "NNN text" (space, not dash, after the code).
      const m = buffer.match(/(?:^|\r\n)(\d{3}) [^\r\n]*\r\n$/);
      if (m && waiter) {
        const reply = buffer;
        buffer = '';
        const w = waiter;
        waiter = null;
        w(reply);
      }
    });
    const fail = (err: Error) => {
      failure ??= err;
      if (waiter) {
        const w = waiter;
        waiter = null;
        w('');
      }
    };
    s.on('error', fail);
    // A server that hangs up without an answer would otherwise be waited for until the deadline.
    s.on('close', () => fail(new Error('The mail server closed the connection.')));
  };
  attach(socket);

  const read = () =>
    new Promise<string>((resolve) => {
      waiter = resolve;
    });
  const expect = async (codes: number[]): Promise<string> => {
    const reply = await read();
    if (failure) throw failure;
    const lastLine = reply.trimEnd().split('\r\n').pop() ?? '';
    const code = Number(lastLine.slice(0, 3));
    if (!codes.includes(code)) throw new Error(`SMTP error: ${lastLine.slice(0, 200)}`);
    return reply;
  };
  const send = async (line: string, codes: number[]) => {
    socket.write(`${line}\r\n`);
    return expect(codes);
  };

  try {
    await expect([220]);
    const ehloName = 'mayo.localhost';
    let caps = await send(`EHLO ${ehloName}`, [250]);

    if (!encrypted && /STARTTLS/i.test(caps)) {
      await send('STARTTLS', [220]);
      const plain = socket;
      socket = tls.connect({ socket: plain, servername: config.host });
      await new Promise<void>((resolve, reject) => {
        socket.once('secureConnect', () => resolve());
        socket.once('error', reject);
      });
      plain.removeAllListeners('data');
      attach(socket);
      encrypted = true;
      caps = await send(`EHLO ${ehloName}`, [250]);
    }

    if (config.user) {
      if (!encrypted && !isLocalHost(config.host) && !config.allowInsecureAuth) {
        throw new Error('Refusing to send SMTP credentials over an unencrypted connection.');
      }
      const base64 = (value: string) => Buffer.from(value, 'utf8').toString('base64');
      const methods = /^250[ -]AUTH[ =](.*)$/im.exec(caps)?.[1]?.toUpperCase().split(/\s+/) ?? [];
      if (methods.includes('LOGIN') && !methods.includes('PLAIN')) {
        // Some providers (Microsoft 365) offer only this one.
        await send('AUTH LOGIN', [334]);
        await send(base64(config.user), [334]);
        await send(base64(config.pass), [235]);
      } else {
        await send(`AUTH PLAIN ${base64(`\0${config.user}\0${config.pass}`)}`, [235]);
      }
    }

    await send(`MAIL FROM:<${fromAddress}>`, [250]);
    await send(`RCPT TO:<${msg.to}>`, [250, 251]);
    await send('DATA', [354]);
    await send(`${data}\r\n.`, [250]);
    socket.write('QUIT\r\n');
  } finally {
    socket.end();
  }
}

/** Sends an email using the configured transport. Never throws; returns a result. */
/** Longest a send may take in total (each SMTP step also has its own idle timeout). */
const SEND_DEADLINE_MS = 25_000;

export async function sendMail(msg: MailMessage): Promise<MailResult> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<MailResult>((resolve) => {
    timer = setTimeout(() => resolve({ sent: false, reason: 'error', error: 'Sending took too long.' }), SEND_DEADLINE_MS);
    timer.unref();
  });
  return Promise.race([deliverMail(msg), late]).finally(() => clearTimeout(timer));
}

/**
 * Site-wide email layout: plugins with `hooks:email_html` may wrap or restyle the HTML part (context: the
 * subject only; the recipient is private). The result is sanitised again; a non-string or empty result
 * keeps the original HTML. Plain-text-only mail is never touched.
 */
export async function applyEmailLayout(msg: MailMessage): Promise<MailMessage> {
  if (!msg.html) return msg;
  const out = await pluginEngine.filters.apply<unknown>('email_html', msg.html, { subject: msg.subject }).catch(() => msg.html);
  const html = typeof out === 'string' && out !== msg.html ? sanitizeEmailHtml(out) : '';
  return html ? { ...msg, html } : msg;
}

async function deliverMail(input: MailMessage): Promise<MailResult> {
  const msg = await applyEmailLayout(input);
  try {
    if (transportOverride) return await transportOverride(msg);
    const env = getEnvConfig();
    if (!env.SMTP_HOST) {
      logger.warn({ to: msg.to, subject: msg.subject }, 'Email not sent: SMTP is not configured (set SMTP_HOST).');
      return { sent: false, reason: 'not_configured' };
    }
    await smtpSend(
      { host: env.SMTP_HOST, port: env.SMTP_PORT, user: env.SMTP_USER, pass: env.SMTP_PASS, from: env.SMTP_FROM },
      msg
    );
    return { sent: true };
  } catch (err) {
    logger.error({ err, to: msg.to }, 'Email delivery failed');
    // Subject only: the recipient and body can be private.
    fireHook('wp_mail_failed', { subject: msg.subject, error: err instanceof Error ? err.message.slice(0, 500) : String(err).slice(0, 500) });
    return { sent: false, reason: 'error', error: err instanceof Error ? err.message : String(err) };
  }
}
