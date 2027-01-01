import { describe, it, expect, afterEach } from 'vitest';
import { join } from 'node:path';
import { createDatabase, type DatabaseConnection } from '../../src/server/db/client.js';
import { runMigrations } from '../../src/server/db/migrate.js';
import { createForm, submitForm, type FormFieldConfig } from '../../src/plugins/form-builder/form-service.js';

// Task 130 (server side): a conditional field is only as visible as the field it
// depends on, and a phone number needs digits, not just phone-shaped punctuation.

let conn: DatabaseConnection | undefined;
afterEach(() => conn?.close());

const setup = async (fields: FormFieldConfig[]) => {
  conn = createDatabase(':memory:');
  runMigrations(conn.db, join(process.cwd(), 'src', 'server', 'db', 'migrations'));
  const db = conn.db as never;
  const form = await createForm(db, { name: 'Wave2 form', fields });
  return { db, form };
};

describe('form conditions and phone validation (task 130)', () => {
  it('a field depending on a hidden field is neither required nor stored', async () => {
    const { db, form } = await setup([
      { key: 'kind', label: 'Kind', type: 'radio', required: true, options: ['a', 'other'] },
      { key: 'detail', label: 'Detail', type: 'text', required: false, showIf: { field: 'kind', equals: 'other' } },
      { key: 'more', label: 'More', type: 'text', required: true, showIf: { field: 'detail', equals: 'x' } },
    ]);
    // detail is hidden (kind=a), so a stray detail=x must not reveal/require "more".
    const hidden = await submitForm(db, { formIdOrSlug: form.id, payload: { kind: 'a', detail: 'x', more: 'sneaky' } });
    expect(hidden.data).toEqual({ kind: 'a', detail: '', more: '' });
    // The whole chain shown: "more" is required and stored.
    await expect(submitForm(db, { formIdOrSlug: form.id, payload: { kind: 'other', detail: 'x' } })).rejects.toThrow(/More/);
    const shown = await submitForm(db, { formIdOrSlug: form.id, payload: { kind: 'other', detail: 'x', more: 'yes please' } });
    expect(shown.data.more).toBe('yes please');
  });

  it('a condition on a checkbox/consent matches its stored value, however it was sent', async () => {
    const { db, form } = await setup([
      { key: 'agree', label: 'I agree', type: 'consent', required: false },
      { key: 'why', label: 'Why', type: 'text', required: true, showIf: { field: 'agree', equals: 'yes' } },
    ]);
    // JSON true and the HTML checkbox value "yes" are the same stored answer.
    const byJson = await submitForm(db, { formIdOrSlug: form.id, payload: { agree: true, why: 'because' } });
    expect(byJson.data).toEqual({ agree: 'yes', why: 'because' });
    await expect(submitForm(db, { formIdOrSlug: form.id, payload: { agree: 'on' } })).rejects.toThrow(/Why/);
    const off = await submitForm(db, { formIdOrSlug: form.id, payload: { agree: 'no', why: 'sneaky' } });
    expect(off.data).toEqual({ agree: '', why: '' });
  });

  it('a condition cycle or a missing controlling field hides the field instead of trusting the payload', async () => {
    const { db, form } = await setup([
      { key: 'a', label: 'A', type: 'text', required: true, showIf: { field: 'b', equals: 'x' } },
      { key: 'b', label: 'B', type: 'text', required: true, showIf: { field: 'a', equals: 'x' } },
      { key: 'c', label: 'C', type: 'text', required: true, showIf: { field: 'nope', equals: 'x' } },
    ]);
    const res = await submitForm(db, { formIdOrSlug: form.id, payload: { a: 'x', b: 'x', c: 'x', nope: 'x' } });
    expect(res.data).toEqual({ a: '', b: '', c: '' });
  });

  it('a phone number needs 7 to 15 digits, not just phone-shaped punctuation', async () => {
    const { db, form } = await setup([{ key: 'phone', label: 'Phone', type: 'phone', required: true }]);
    for (const bad of ['1-----', '1 ( ) . -', '+91 123', '1234567890123456']) {
      await expect(submitForm(db, { formIdOrSlug: form.id, payload: { phone: bad } }), bad).rejects.toThrow(/phone number/);
    }
    for (const good of ['+91 98765 43210', '020 7946 0958', '+1 (415) 555-0132', '1234567']) {
      const res = await submitForm(db, { formIdOrSlug: form.id, payload: { phone: good } });
      expect(res.data.phone).toBe(good);
    }
  });
});
