import { describe, it, expect, afterEach } from 'vitest';
import { sendMail, setMailTransport, type MailMessage } from '../../src/server/services/email/mailer.js';
import { pluginEngine } from '../../src/server/services/plugins/plugin-engine.js';

describe('email layout filter email_html (R2.2)', () => {
  afterEach(() => {
    pluginEngine.removeAllForPlugin('layout-test');
    setMailTransport(null);
  });

  const capture = () => {
    const sent: MailMessage[] = [];
    setMailTransport(async (m) => {
      sent.push(m);
      return { sent: true };
    });
    return sent;
  };

  it('wraps HTML mail with the site layout and sanitises the result', async () => {
    const sent = capture();
    const seen: unknown[] = [];
    pluginEngine.filters.on(
      'email_html',
      (html: string, ctx: unknown) => {
        seen.push(ctx);
        return `<h1>My Site</h1>${html}<p>Footer <a href="https://s.test/unsub">unsubscribe</a></p><script>x()</script><img src="https://t.test/p.gif">`;
      },
      10,
      'layout-test'
    );
    await sendMail({ to: 'a@b.test', subject: 'Hi', text: 'Body', html: '<p>Body</p>' });
    expect(sent[0]?.html).toBe('<h1>My Site</h1><p>Body</p><p>Footer <a href="https://s.test/unsub" rel="noopener noreferrer">unsubscribe</a></p>');
    expect(sent[0]?.text).toBe('Body');
    expect(seen).toEqual([{ subject: 'Hi' }]);
  });

  it('keeps the original HTML when the layout returns nothing usable, and never touches plain-text mail', async () => {
    const sent = capture();
    let calls = 0;
    pluginEngine.filters.on('email_html', () => { calls++; return '<script>only()</script>'; }, 10, 'layout-test');
    await sendMail({ to: 'a@b.test', subject: 'Hi', text: 'Body', html: '<p>Body</p>' });
    await sendMail({ to: 'a@b.test', subject: 'Plain', text: 'Only text' });
    expect(sent[0]?.html).toBe('<p>Body</p>');
    expect(sent[1]).toEqual({ to: 'a@b.test', subject: 'Plain', text: 'Only text' });
    expect(calls).toBe(1);
  });
});
