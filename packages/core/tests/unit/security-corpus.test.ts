import { describe, expect, it } from 'vitest';
import AdmZip from 'adm-zip';
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isPrivateOrReservedIp } from '../../src/server/services/plugins/plugin-http.js';
import { extractPackageZip, ZipSecurityError } from '../../src/server/services/shared/zip-utils.js';
import { scanBuffer } from '../../src/server/services/media/av-scan.js';

// SEC-SSRF/INJ corpus (#110) and the EICAR check for media AV (#55).

describe('SSRF: odd IP spellings are blocked once the URL parser has normalised them', () => {
  const urls = [
    'http://2130706433/', // decimal 127.0.0.1
    'http://0x7f000001/', // hex
    'http://0177.0.0.1/', // octal
    'http://127.1/', // short form
    'http://0/', // 0.0.0.0
    'http://[::1]/',
    'http://[::ffff:7f00:1]/', // mapped loopback
    'http://[::ffff:169.254.169.254]/', // mapped metadata
    'http://[::127.0.0.1]/', // IPv4-compatible
    'http://[64:ff9b::7f00:1]/', // NAT64
    'http://[2002:7f00:1::]/', // 6to4
    'http://169.254.169.254/latest/meta-data/',
    'http://[fd00:ec2::254]/', // AWS IPv6 metadata
    'http://100.100.100.200/', // Alibaba metadata (CGNAT)
  ];
  for (const u of urls) {
    it(`blocks ${u}`, () => {
      expect(isPrivateOrReservedIp(new URL(u).hostname)).toBe(true);
    });
  }
  it('lets a public address through', () => {
    expect(isPrivateOrReservedIp('93.184.216.34')).toBe(false);
    expect(isPrivateOrReservedIp('2606:2800:220:1:248:1893:25c8:1946')).toBe(false);
  });
});

function pack(entries: Array<[string, Buffer | string]>): Buffer {
  const zip = new AdmZip();
  for (const [name, data] of entries) zip.addFile(name, Buffer.isBuffer(data) ? data : Buffer.from(data));
  // addFile() cleans '..' out of names; set the raw hostile name afterwards, as a crafted archive would.
  entries.forEach(([name], i) => { zip.getEntries()[i].entryName = name; });
  return zip.toBuffer();
}
const manifest = JSON.stringify({ slug: 'corpus', name: 'Corpus', version: '1.0.0' });
function extract(buf: Buffer): void {
  const out = mkdtempSync(join(tmpdir(), 'mayo-zip-'));
  extractPackageZip(buf, 'plugin.json', () => join(out, 'corpus'));
}

describe('zip corpus', () => {
  it('rejects zip-slip entry names', () => {
    for (const name of ['../evil.js', 'a/../../evil.js', '/etc/passwd', 'C:\\evil.js', '..\\evil.js']) {
      const buf = pack([['plugin.json', manifest], [name, 'x']]);
      expect(() => extract(buf), name).toThrowError(ZipSecurityError);
    }
  });
  it('rejects a 100:1+ expansion bomb', () => {
    const buf = pack([['plugin.json', manifest], ['big.bin', Buffer.alloc(20 * 1024 * 1024)]]);
    expect(() => extract(buf)).toThrowError(/compression ratio/i);
  });
});

describe.skipIf(process.platform === 'win32')('EICAR through a fake scanner', () => {
  it('reports infected for the EICAR string and clean otherwise', async () => {
    const f = join(mkdtempSync(join(tmpdir(), 'mayo-fakeav-')), 'scanner.sh');
    writeFileSync(f, '#!/bin/sh\nfor last; do :; done\ngrep -q "EICAR-STANDARD-ANTIVIRUS-TEST-FILE" "$last" && exit 1\nexit 0\n');
    chmodSync(f, 0o755);
    const eicar = Buffer.from('X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*');
    expect(await scanBuffer(eicar, { AV_SCANNER_PATH: f })).toBe('infected');
    expect(await scanBuffer(Buffer.from('hello'), { AV_SCANNER_PATH: f })).toBe('clean');
  });
});
