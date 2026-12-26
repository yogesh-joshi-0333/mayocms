/**
 * The upload library hands over file names as Latin-1, so `બ્રેડ.jpg` arrives as `àª¬...`.
 * Turn the bytes back into UTF-8, but only when that is valid UTF-8; a name that really was
 * Latin-1 (for example `café.jpg` sent by an old client) stays as it is.
 */
export function fixUploadFileName(name: string): string {
  if (!name || /^[\x00-\x7f]*$/.test(name)) return name;
  // A real Latin-1 name has no character above U+00FF; anything higher is already proper Unicode.
  for (let i = 0; i < name.length; i++) if (name.charCodeAt(i) > 0xff) return name;
  const decoded = Buffer.from(name, 'latin1').toString('utf8');
  return decoded.includes('�') ? name : decoded;
}
