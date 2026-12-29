import { describe, expect, it } from 'vitest';
import { formatSiteDate, formatSiteDateTime, isValidTimeZone, siteTimeToIso, timeZoneNames } from '../../src/shared/site-date';

// 2026-03-01 20:30:05 UTC = 2026-03-02 02:00:05 in India (UTC+5:30).
const ISO = '2026-03-01T20:30:05.000Z';

describe('formatSiteDate (scan B8: timezone + date format)', () => {
  it('uses the default format in UTC', () => {
    expect(formatSiteDate(ISO)).toBe('2026-03-01');
    expect(formatSiteDate(ISO, { timezone: 'UTC', dateFormat: 'YYYY-MM-DD' })).toBe('2026-03-01');
  });

  it('moves the date into the site time zone', () => {
    expect(formatSiteDate(ISO, { timezone: 'Asia/Kolkata' })).toBe('2026-03-02');
    expect(formatSiteDate(ISO, { timezone: 'America/New_York', dateFormat: 'D MMM YYYY, h:mm A' })).toBe('1 Mar 2026, 3:30 PM');
  });

  it('knows every token and keeps [literal] text', () => {
    expect(formatSiteDate(ISO, { timezone: 'Asia/Kolkata', dateFormat: 'dddd, D MMMM YYYY [at] HH:mm:ss' })).toBe(
      'Monday, 2 March 2026 at 02:00:05'
    );
    expect(formatSiteDate(ISO, { dateFormat: 'ddd DD/MM/YY M hh a H' })).toBe('Sun 01/03/26 3 08 pm 20');
  });

  it('falls back safely', () => {
    expect(formatSiteDate(ISO, { timezone: 'Mars/Olympus', dateFormat: '' })).toBe('2026-03-01');
    expect(formatSiteDate(null)).toBe('');
    expect(formatSiteDate('not a date')).toBe('');
    expect(formatSiteDate(new Date(ISO), { timezone: 'Asia/Kolkata', dateFormat: 'YYYY' })).toBe('2026');
  });

  it('adds the time to a format without one', () => {
    const at = '2027-02-01T04:30:00.000Z';
    expect(formatSiteDateTime(at, { timezone: 'Asia/Kolkata', dateFormat: 'D MMMM YYYY' })).toBe('1 February 2027 10:00');
    expect(formatSiteDateTime(at, { dateFormat: 'DD/MM/YYYY h:mm A' })).toBe('01/02/2027 4:30 AM');
    expect(formatSiteDateTime(null)).toBe('');
  });

  it('reads a time without a zone in the site time zone, also around summer time', () => {
    expect(siteTimeToIso('2027-02-01T10:00:00', 'Asia/Kolkata')).toBe('2027-02-01T04:30:00.000Z');
    expect(siteTimeToIso('2027-07-01T10:00:00', 'Europe/Berlin')).toBe('2027-07-01T08:00:00.000Z');
    expect(siteTimeToIso('2027-03-28T03:30:00', 'Europe/Berlin')).toBe('2027-03-28T01:30:00.000Z');
    expect(siteTimeToIso('soon', 'UTC')).toBeNull();
  });

  it('checks time zone names', () => {
    expect(isValidTimeZone('Europe/Berlin')).toBe(true);
    expect(isValidTimeZone('UTC')).toBe(true);
    expect(isValidTimeZone('Mars/Olympus')).toBe(false);
    expect(isValidTimeZone('')).toBe(false);
  });
});

describe('admin lists show the site time zone and format (QA U29)', () => {
  it('formatSiteDateTime adds the time in the site time zone', async () => {
    const { formatSiteDateTime } = await import('../../src/shared/site-date');
    expect(formatSiteDateTime('2026-12-26T20:00:00.000Z', { timezone: 'Asia/Kolkata' })).toBe('2026-12-27 01:30');
    expect(formatSiteDateTime('2026-12-26T20:00:00.000Z', { timezone: 'UTC', dateFormat: 'D MMMM YYYY' })).toBe('26 December 2026 20:00');
  });
});

describe('timeZoneNames (U6: searchable time zone list)', () => {
  it('lists UTC and Asia/Kolkata, and every entry is accepted by the validator', () => {
    const names = timeZoneNames();
    expect(names).toContain('UTC');
    expect(names).toContain('Asia/Kolkata');
    expect(names.every((n) => isValidTimeZone(n))).toBe(true);
    expect(isValidTimeZone('Rajkot')).toBe(false);
  });
});

describe('editor schedule input in the site time zone (task 60)', () => {
  it('isoToSiteInput shows the stored time in the site zone, not the browser zone', async () => {
    const { isoToSiteInput, siteInputToIso } = await import('../../src/shared/site-date');
    expect(isoToSiteInput('2026-03-01T20:30:00.000Z', 'Asia/Kolkata')).toBe('2026-03-02T02:00');
    expect(isoToSiteInput('2026-03-01T20:30:00.000Z', 'UTC')).toBe('2026-03-01T20:30');
    expect(isoToSiteInput(null, 'Asia/Kolkata')).toBe('');
    expect(isoToSiteInput('junk', 'Asia/Kolkata')).toBe('');
    // Round trip: what the editor types is read in the site zone.
    expect(siteInputToIso('2026-03-02T02:00', 'Asia/Kolkata')).toBe('2026-03-01T20:30:00.000Z');
    expect(siteInputToIso('', 'Asia/Kolkata')).toBeNull();
  });
});
