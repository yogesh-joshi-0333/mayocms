import { describe, it, expect } from 'vitest';
import net from 'node:net';
import type { AddressInfo } from 'node:net';
import { buildMimeMessage, smtpSend } from '../../src/server/services/email/mailer.js';

/** Tiny fake SMTP server: records commands and the DATA payload. */
function fakeSmtp(auth = 'PLAIN'): Promise<{ port: number; commands: string[]; data: () => string; close: () => void }> {
  const commands: string[] = [];
  let payload = '';
  const server = net.createServer((sock) => {
    let inData = false;
    let loginSteps = 0;
    let buf = '';
    sock.write('220 fake ESMTP\r\n');
    sock.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      let idx: number;
      while ((idx = buf.indexOf('\r\n')) >= 0) {
        const line = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        if (inData) {
          if (line === '.') {
            inData = false;
            sock.write('250 queued\r\n');
          } else payload += line + '\r\n';
          continue;
        }
        commands.push(line);
        if (line.startsWith('EHLO')) sock.write(`250-fake\r\n250-AUTH ${auth}\r\n250 OK\r\n`);
        else if (line === 'AUTH LOGIN') { loginSteps = 2; sock.write('334 VXNlcm5hbWU6\r\n'); }
        else if (loginSteps > 0) sock.write(--loginSteps ? '334 UGFzc3dvcmQ6\r\n' : '235 ok\r\n');
        else if (line.startsWith('AUTH PLAIN')) sock.write('235 ok\r\n');
        else if (line.startsWith('MAIL FROM') || line.startsWith('RCPT TO')) sock.write('250 ok\r\n');
        else if (line === 'DATA') {
          inData = true;
          sock.write('354 go\r\n');
        } else if (line === 'QUIT') sock.end('221 bye\r\n');
      }
    });
  });
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () =>
      resolve({
        port: (server.address() as AddressInfo).port,
        commands,
        data: () => payload,
        close: () => server.close(),
      })
    )
  );
}

describe('C14: zero-dependency SMTP mailer', () => {
  it('rejects header injection and bad recipients', () => {
    expect(() => buildMimeMessage('a@b.co', { to: 'x@y.co\r\nBcc: evil@z.co', subject: 's', text: 't' })).toThrow(/line break/);
    expect(() => buildMimeMessage('a@b.co', { to: 'x@y.co', subject: 'hi\nBcc: evil@z.co', text: 't' })).toThrow(/line break/);
    expect(() => buildMimeMessage('a@b.co', { to: 'not-an-email', subject: 's', text: 't' })).toThrow(/recipient/);
  });

  it('speaks SMTP (EHLO, AUTH PLAIN, MAIL, RCPT, DATA) and delivers a base64 UTF-8 body', async () => {
    const smtp = await fakeSmtp();
    try {
      await smtpSend(
        { host: '127.0.0.1', port: smtp.port, user: 'u', pass: 'p', from: 'Mayo <noreply@example.com>' },
        { to: 'ana@example.com', subject: 'Héllo', text: 'Line one\n.starts with a dot\nLink: https://x.test/r?t=1' }
      );
      expect(smtp.commands[0]).toMatch(/^EHLO /);
      expect(smtp.commands).toContain('MAIL FROM:<noreply@example.com>');
      expect(smtp.commands).toContain('RCPT TO:<ana@example.com>');
      expect(smtp.commands.some((c) => c.startsWith('AUTH PLAIN '))).toBe(true);
      const raw = smtp.data();
      expect(raw).toContain('Subject: =?UTF-8?B?');
      const body = raw.split('\r\n\r\n')[1] ?? '';
      const decoded = Buffer.from(body.replace(/\r\n/g, ''), 'base64').toString('utf8');
      expect(decoded).toContain('.starts with a dot');
      expect(decoded).toContain('https://x.test/r?t=1');
    } finally {
      smtp.close();
    }
  });

  it('signs in with LOGIN when the server does not offer PLAIN', async () => {
    const smtp = await fakeSmtp('LOGIN XOAUTH2');
    try {
      await smtpSend({ host: '127.0.0.1', port: smtp.port, user: 'u', pass: 'p', from: 'a@b.co' }, { to: 'x@y.co', subject: 's', text: 't' });
      const at = smtp.commands.indexOf('AUTH LOGIN');
      expect(smtp.commands.slice(at, at + 3)).toEqual(['AUTH LOGIN', 'dQ==', 'cA==']);
    } finally {
      smtp.close();
    }
  });

  it('reports a server that hangs up at once', async () => {
    const server = net.createServer((sock) => sock.end());
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const send = smtpSend({ host: '127.0.0.1', port: (server.address() as AddressInfo).port, user: '', pass: '', from: 'a@b.co', timeoutMs: 3000 }, { to: 'x@y.co', subject: 's', text: 't' });
      await expect(send).rejects.toThrow('closed the connection');
    } finally {
      server.close();
    }
  });

  it('folds a long subject into encoded words of at most 75 characters and keeps every character', () => {
    const subject = 'Café été – '.repeat(12) + '🌿';
    const head = buildMimeMessage('a@b.co', { to: 'x@y.co', subject, text: 't' }).split('\r\n\r\n')[0];
    const words = head.match(/=\?UTF-8\?B\?[^?]*\?=/g) ?? [];
    expect(words.length).toBeGreaterThan(1);
    expect(words.every((w) => w.length <= 75)).toBe(true);
    expect(words.map((w) => Buffer.from(w.slice(10, -2), 'base64').toString('utf8')).join('')).toBe(subject);
  });

  it('sends answers to the visitor, and leaves out an address that could break the header', () => {
    const mail = (replyTo: string) => buildMimeMessage('a@b.co', { to: 'x@y.co', subject: 's', text: 't', replyTo });
    expect(mail('nora@example.com')).toContain('\r\nReply-To: nora@example.com\r\n');
    expect(mail('nora@example.com\r\nBcc: evil@z.co')).not.toContain('Reply-To');
  });
});
