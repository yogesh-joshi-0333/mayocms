import { describe, it, expect, afterEach } from 'vitest';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { createDatabase, type DatabaseConnection } from '../../src/server/db/client.js';
import { runMigrations } from '../../src/server/db/migrate.js';
import { backgroundJobs } from '../../src/server/db/schema.js';
import { execAll } from '../../src/server/db/async-adapter.js';
import { createForm, deleteForm, submitForm } from '../../src/plugins/form-builder/form-service.js';
import { FieldsSchema } from '../../src/plugins/form-builder/index.js';
import {
  deliverFormWebhook,
  getFormWebhook,
  setFormWebhook,
} from '../../src/plugins/form-builder/form-webhook.js';
import { verifyWebhookSignature } from '../../src/server/services/webhooks/webhook-service.js';

// Task 130 (server side): the advanced field settings the service already
// honours (helpText/step/showIf/min/max) must be accepted by the API schema,
// and a form can have its own signed webhook: submissions are queued for
// delivery, signed like other Mayo webhooks, and the secret never comes back
// out of the API or into the queued job.

let conn: DatabaseConnection | undefined;
afterEach(() => conn?.close());

const setup = async () => {
  conn = createDatabase(':memory:');
  runMigrations(conn.db, join(process.cwd(), 'src', 'server', 'db', 'migrations'));
  const db = conn.db as never;
  const form = await createForm(db, {
    name: 'Contact',
    fields: [
      { key: 'kind', label: 'Kind', type: 'radio', required: true, options: ['a', 'other'] },
      { key: 'detail', label: 'Detail', type: 'text', required: false },
    ],
  });
  return { db, form };
};

describe('form field settings in the API schema (task 130)', () => {
  it('accepts helpText, step, showIf and number min/max', () => {
    const parsed = FieldsSchema.safeParse([
      { key: 'kind', label: 'Kind', type: 'radio', required: true, options: ['a', 'other'] },
      {
        key: 'detail', label: 'Detail', type: 'text', required: true,
        helpText: 'Tell us more', step: 2, showIf: { field: 'kind', equals: 'other' },
      },
      { key: 'age', label: 'Age', type: 'number', required: false, min: 0, max: 130 },
    ]);
    expect(parsed.success).toBe(true);
  });

  it('refuses settings that would make a field unreachable or meaningless', () => {
    const bad: unknown[] = [
      // min above max; min/max on a non-number field
      [{ key: 'age', label: 'Age', type: 'number', required: false, min: 10, max: 5 }],
      [{ key: 'name', label: 'Name', type: 'text', required: false, min: 1 }],
      // step must be a small whole number
      [{ key: 'name', label: 'Name', type: 'text', required: false, step: 0 }],
      [{ key: 'name', label: 'Name', type: 'text', required: false, step: 1.5 }],
      // showIf naming a missing field, itself, or a cycle
      [{ key: 'a', label: 'A', type: 'text', required: false, showIf: { field: 'nope', equals: 'x' } }],
      [{ key: 'a', label: 'A', type: 'text', required: false, showIf: { field: 'a', equals: 'x' } }],
      [
        { key: 'a', label: 'A', type: 'text', required: false, showIf: { field: 'b', equals: 'x' } },
        { key: 'b', label: 'B', type: 'text', required: false, showIf: { field: 'a', equals: 'x' } },
      ],
      // showIf value the controlling field can never hold
      [
        { key: 'kind', label: 'Kind', type: 'radio', required: true, options: ['a', 'other'] },
        { key: 'detail', label: 'Detail', type: 'text', required: false, showIf: { field: 'kind', equals: 'never' } },
      ],
      [
        { key: 'agree', label: 'Agree', type: 'consent', required: false },
        { key: 'why', label: 'Why', type: 'text', required: false, showIf: { field: 'agree', equals: 'maybe' } },
      ],
      [
        { key: 'age', label: 'Age', type: 'number', required: false },
        { key: 'why', label: 'Why', type: 'text', required: false, showIf: { field: 'age', equals: 'old' } },
      ],
    ];
    for (const fields of bad) {
      expect(FieldsSchema.safeParse(fields).success, JSON.stringify(fields)).toBe(false);
    }
  });
});

describe('per-form signed webhook (task 130)', () => {
  it('stores the config privately: reads show the address, never the secret', async () => {
    const { db, form } = await setup();
    expect(await getFormWebhook(db, form.id)).toEqual({ webhookUrl: null, webhookSecretSet: false });
    const saved = await setFormWebhook(db, form.id, {
      url: 'https://example.com/contact',
      secret: 'a-long-enough-secret',
    }, { allowPrivate: true });
    expect(saved.webhookUrl).toBe('https://example.com/contact');
    expect(saved.webhookSecretSet).toBe(true);
    expect(JSON.stringify(saved)).not.toContain('a-long-enough-secret');
    expect(await getFormWebhook(db, form.id)).toEqual({
      webhookUrl: 'https://example.com/contact',
      webhookSecretSet: true,
    });
  });

  it('generates a secret once when none is given, and refuses unsafe addresses', async () => {
    const { db, form } = await setup();
    const saved = await setFormWebhook(db, form.id, { url: 'https://example.com/x' }, { allowPrivate: true });
    expect(saved.webhookSecret).toMatch(/^[0-9a-f]{48}$/);
    // Changing only the address keeps the secret (no new one is shown).
    const moved = await setFormWebhook(db, form.id, { url: 'https://example.com/y' }, { allowPrivate: true });
    expect(moved.webhookSecret).toBeUndefined();
    await expect(setFormWebhook(db, form.id, { url: 'https://127.0.0.1/hook' })).rejects.toThrow();
    await expect(setFormWebhook(db, form.id, { url: 'javascript:alert(1)' })).rejects.toThrow();
    await expect(
      setFormWebhook(db, form.id, { url: 'https://example.com/z', secret: 'short' }),
    ).rejects.toThrow(/secret/i);
    await expect(setFormWebhook(db, 'no-such-form', { url: 'https://example.com/z' })).rejects.toThrow(
      /not found/i,
    );
  });

  it('queues one signed delivery per real submission, none for spam, with no secret or answers in the job', async () => {
    const { db, form } = await setup();
    await setFormWebhook(db, form.id, { url: 'https://example.com/contact', secret: 'a-long-enough-secret' }, { allowPrivate: true });
    const spam = await submitForm(db, { formIdOrSlug: form.id, payload: { _hp: 'bot', kind: 'a' } });
    expect(spam.isSpam).toBe(true);
    const real = await submitForm(db, { formIdOrSlug: form.id, payload: { kind: 'other', detail: 'hello' } });
    const rows = await execAll(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (conn!.db as any).select().from(backgroundJobs).where(eq(backgroundJobs.type, 'form:webhook-deliver')),
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].payloadJson).toContain(real.submissionId);
    expect(rows[0].payloadJson).not.toContain('a-long-enough-secret');
    expect(rows[0].payloadJson).not.toContain('hello');
  });

  it('delivers the answers signed with the form secret; a non-2xx answer fails for retry', async () => {
    const { db, form } = await setup();
    await setFormWebhook(db, form.id, { url: 'https://example.com/contact', secret: 'a-long-enough-secret' }, { allowPrivate: true });
    const real = await submitForm(db, { formIdOrSlug: form.id, payload: { kind: 'other', detail: 'hello' } });

    let seen: { url: string; headers: Record<string, string>; body: string } | undefined;
    const fetchFn = (async (url: string, init: { headers: Record<string, string>; body: string }) => {
      seen = { url: String(url), headers: init.headers, body: init.body };
      return new Response('ok', { status: 200 });
    }) as never;
    const result = await deliverFormWebhook(db, form.id, real.submissionId, { fetchFn, allowPrivate: true });
    expect(result).toBe('delivered');
    expect(seen!.url).toBe('https://example.com/contact');
    expect(seen!.headers['X-Mayo-Event']).toBe('form_submitted');
    expect(seen!.headers['X-Mayo-Delivery']).toBe(real.submissionId);
    expect(
      verifyWebhookSignature(
        'a-long-enough-secret',
        seen!.headers['X-Mayo-Timestamp']!,
        seen!.body,
        seen!.headers['X-Mayo-Signature-256']!,
      ),
    ).toBe(true);
    const payload = JSON.parse(seen!.body) as { event: string; data: { formId: string; fields: Record<string, string> } };
    expect(payload.event).toBe('form_submitted');
    expect(payload.data.formId).toBe(form.id);
    expect(payload.data.fields).toEqual({ kind: 'other', detail: 'hello' });

    const failing = (async () => new Response('no', { status: 500 })) as never;
    await expect(
      deliverFormWebhook(db, form.id, real.submissionId, { fetchFn: failing, allowPrivate: true }),
    ).rejects.toThrow(/500/);
  });

  it('skips delivery when the webhook was removed or the submission is gone, and deletes config with the form', async () => {
    const { db, form } = await setup();
    await setFormWebhook(db, form.id, { url: 'https://example.com/contact', secret: 'a-long-enough-secret' }, { allowPrivate: true });
    const real = await submitForm(db, { formIdOrSlug: form.id, payload: { kind: 'a' } });
    let called = 0;
    const fetchFn = (async () => {
      called += 1;
      return new Response('ok', { status: 200 });
    }) as never;
    expect(await deliverFormWebhook(db, form.id, 'gone-submission', { fetchFn, allowPrivate: true })).toBe('skipped');
    await setFormWebhook(db, form.id, { url: '' });
    expect(await getFormWebhook(db, form.id)).toEqual({ webhookUrl: null, webhookSecretSet: false });
    expect(await deliverFormWebhook(db, form.id, real.submissionId, { fetchFn, allowPrivate: true })).toBe('skipped');
    expect(called).toBe(0);

    await setFormWebhook(db, form.id, { url: 'https://example.com/contact', secret: 'a-long-enough-secret' }, { allowPrivate: true });
    await deleteForm(db, form.id);
    expect(await getFormWebhook(db, form.id)).toEqual({ webhookUrl: null, webhookSecretSet: false });
  });
});
