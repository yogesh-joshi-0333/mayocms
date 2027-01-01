import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { FieldError, fieldErrorsFrom, invalidProps } from '../../src/admin/components/FieldError.js';
import { SETTINGS_FIELD_TARGETS } from '../../src/admin/views/SettingsView.js';

// V1 (2027-01-01 admin list): a refused save must name the field beside the
// field (aria-invalid + described-by + text under it), like model records,
// not only in one message at the top of Users / Settings.
describe('field-level server errors', () => {
  it('reads the details list the server sends', () => {
    expect(
      fieldErrorsFrom({
        code: 'VALIDATION_ERROR',
        message: 'Invalid user input.',
        details: [
          { path: 'email', message: 'Give a valid email address.' },
          { path: 'password', message: 'Too short.' },
          { path: 'email', message: 'second message for the same field is not stacked' },
          { path: '', message: 'no field' },
          { message: 'no path' },
          'junk',
        ],
      }),
    ).toEqual({ email: 'Give a valid email address.', password: 'Too short.' });
  });

  it('reads the single-field details shape and ignores junk', () => {
    expect(fieldErrorsFrom({ message: 'taken', details: { field: 'username' } })).toEqual({ username: 'taken' });
    expect(fieldErrorsFrom(undefined)).toEqual({});
    expect(fieldErrorsFrom({ message: 'x', details: 'nope' })).toEqual({});
    expect(fieldErrorsFrom(null)).toEqual({});
  });

  it('marks only the refused field invalid and describes it by its error text', () => {
    const errors = { email: 'Give a valid email address.' };
    expect(invalidProps(errors, 'email', 'users-email')).toEqual({
      'aria-invalid': true,
      'aria-describedby': 'users-email-error',
    });
    expect(invalidProps(errors, 'username', 'users-username')).toEqual({});
    const html = renderToStaticMarkup(createElement(FieldError, { id: 'users-email', errors, field: 'email' }));
    expect(html).toContain('id="users-email-error"');
    expect(html).toContain('Give a valid email address.');
    expect(renderToStaticMarkup(createElement(FieldError, { id: 'users-email', errors, field: 'username' }))).toBe('');
  });

  it('every Settings field the form sends knows its tab and element, so an error can be shown beside it', () => {
    // A refused field may live on another tab than the Save button pressed.
    expect(SETTINGS_FIELD_TARGETS.siteTitle).toEqual({ tab: 'general', id: 'settings-site-title' });
    expect(SETTINGS_FIELD_TARGETS.postsPerPage).toEqual({ tab: 'reading', id: 'settings-blog-pages-show-at-most' });
    expect(SETTINGS_FIELD_TARGETS.defaultCategoryId).toEqual({ tab: 'reading', id: 'settings-default-category' });
    expect(SETTINGS_FIELD_TARGETS.commentsEnabled?.tab).toBe('discussion');
    expect(SETTINGS_FIELD_TARGETS.revisionsPerPost).toEqual({ tab: 'writing', id: 'settings-revisions-per-post' });
    expect(SETTINGS_FIELD_TARGETS.timezone).toEqual({ tab: 'datetime', id: 'settings-timezone' });
    const src = readFileSync('src/admin/views/SettingsView.tsx', 'utf8');
    for (const { id } of Object.values(SETTINGS_FIELD_TARGETS)) {
      expect(src, id).toContain(`id="${id}"`);
    }
    expect(src).toContain('fieldErrorsFrom(json.error)');
    expect(src).toContain('invalidProps(fieldErrors');
    expect(src).toContain('<FieldError');
  });

  it('Users create and invite show the refusal beside the field', () => {
    const src = readFileSync('src/admin/views/UsersView.tsx', 'utf8');
    expect(src).toContain('fieldErrorsFrom(json.error)');
    for (const id of ['users-username', 'users-email', 'users-password', 'invite-email', 'invite-role']) {
      expect(src, id).toContain(`<FieldError id="${id}"`);
    }
    expect(src).toContain('invalidProps(createFieldErrors');
    expect(src).toContain('invalidProps(inviteFieldErrors');
  });

  it('the users API names the field for a clash, a reserved name and a missing role', () => {
    const src = readFileSync('src/server/routes/users.ts', 'utf8');
    // Create + invite refusals carry details:[{path,message}] like the zod ones.
    expect(src).toMatch(/RESERVED_USERNAME[\s\S]{0,200}details: \[\{ path: 'username'/);
    expect(src).toMatch(/USER_ALREADY_EXISTS[\s\S]{0,300}details: \[\{ path: duplicateField/);
    expect(src).toMatch(/A user with that email already exists\.[\s\S]{0,200}details: \[\{ path: 'email'/);
  });
});
