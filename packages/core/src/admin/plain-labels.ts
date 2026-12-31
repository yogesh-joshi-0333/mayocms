/** Plain words for values the server stores as slugs (U27): roles and statuses. */

const ROLE_LABELS: Record<string, string> = {
  'super-admin': 'Super Admin',
  admin: 'Admin',
  administrator: 'Admin',
  editor: 'Editor',
  author: 'Author',
  contributor: 'Contributor',
  subscriber: 'Subscriber',
  member: 'Member',
  customer: 'Customer',
};

/** "super-admin" → "Super Admin"; a custom role slug becomes readable words. */
export function roleLabel(role: string): string {
  const known = ROLE_LABELS[role];
  if (known) return known;
  const words = role.replace(/[-_]+/g, ' ').trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : role;
}

const STATUS_LABELS: Record<string, string> = {
  approved: 'Approved',
  pending: 'Waiting for approval',
  spam: 'Spam',
  trash: 'In the trash',
  publish: 'Published',
  published: 'Published',
  draft: 'Draft',
  private: 'Private',
  scheduled: 'Scheduled',
  ok: 'OK',
  warn: 'Warning',
  fail: 'Problem',
};

/** "pending" → "Waiting for approval"; unknown statuses become readable words. */
export function statusLabel(status: string): string {
  return STATUS_LABELS[status] ?? roleLabel(status);
}
