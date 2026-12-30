import { describe, expect, it } from 'vitest';
import { paginationLinkHeader } from '../../src/server/http/respond.js';

// Task 140: paged list answers carry RFC 8288 Link headers next to the
// meta.pagination body, keeping the caller's other query parameters.
describe('paginationLinkHeader', () => {
  it('builds first/prev/next/last keeping filters', () => {
    const header = paginationLinkHeader('/api/v1/models/gadget', { page: '2', limit: '2', state: 'new' }, { page: 2, totalPages: 5 });
    expect(header).toContain('</api/v1/models/gadget?page=1&limit=2&state=new>; rel="first"');
    expect(header).toContain('</api/v1/models/gadget?page=1&limit=2&state=new>; rel="prev"');
    expect(header).toContain('</api/v1/models/gadget?page=3&limit=2&state=new>; rel="next"');
    expect(header).toContain('</api/v1/models/gadget?page=5&limit=2&state=new>; rel="last"');
  });

  it('omits prev on page 1 and next on the last page; one page still links first/last', () => {
    const first = paginationLinkHeader('/x', {}, { page: 1, totalPages: 3 });
    expect(first).not.toContain('rel="prev"');
    expect(first).toContain('</x?page=2>; rel="next"');
    const last = paginationLinkHeader('/x', { page: '3' }, { page: 3, totalPages: 3 });
    expect(last).not.toContain('rel="next"');
    expect(last).toContain('rel="prev"');
    const only = paginationLinkHeader('/x', {}, { page: 1, totalPages: 1 });
    expect(only).toContain('rel="first"');
    expect(only).toContain('rel="last"');
    expect(only).not.toContain('rel="next"');
  });

  it('drops non-string query values instead of stringifying objects', () => {
    const header = paginationLinkHeader('/x', { page: '1', filter: { a: 'b' }, tag: ['a', 'b'] }, { page: 1, totalPages: 2 });
    expect(header).not.toContain('[object');
    expect(header).toContain('tag=a');
    expect(header).toContain('tag=b');
  });
});
