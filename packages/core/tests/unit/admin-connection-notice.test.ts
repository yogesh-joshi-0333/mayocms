import { expect, it } from 'vitest';
import { connectionMessage } from '../../src/admin/components/ConnectionNotice';

it('speaks up for a lost connection or an unreadable answer, and stays quiet for other errors', () => {
  expect(connectionMessage(new TypeError('Failed to fetch'))).toContain('could not be reached');
  expect(connectionMessage(new SyntaxError('Unexpected token < in JSON at position 0'))).toContain('Try again in a moment');
  expect(connectionMessage(new TypeError("Cannot read properties of undefined (reading 'x')"))).toBeNull();
  expect(connectionMessage('stop')).toBeNull();
});
