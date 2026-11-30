import { describe, it, expect } from 'vitest';
import net from 'node:net';
import type { AddressInfo } from 'node:net';
import { buildMimeMessage, smtpSend } from '../../src/server/services/email/mailer.js';

/** Tiny fake SMTP server: records commands and the DATA payload. */
function fakeSmtp(): Promise<{ port: number; commands: string[]; data: () => string; close: () => void }> {
  const commands: string[] = [];
  let payload = '';
  const server = net.createServer((sock) => {
    let inData = false;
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
        if (line.startsWith('EHLO')) sock.write('250-fake\r\n250-AUTH PLAIN\r\n250 OK\r\n');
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
});
