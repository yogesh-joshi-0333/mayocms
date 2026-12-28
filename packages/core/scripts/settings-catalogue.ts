/**
 * Regenerates docs/configuration.md and docs/settings.schema.json from the settings registry.
 * Run: npm run settings:catalogue (in packages/core). A unit test fails when they drift.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderSettingsCatalogueMarkdown, settingsJsonSchema } from '../src/server/services/system/settings-registry.js';

const docs = join(process.cwd(), '../../docs');
writeFileSync(join(docs, 'configuration.md'), renderSettingsCatalogueMarkdown());
writeFileSync(join(docs, 'settings.schema.json'), `${JSON.stringify(settingsJsonSchema(), null, 2)}\n`);
console.log('Wrote docs/configuration.md and docs/settings.schema.json');
