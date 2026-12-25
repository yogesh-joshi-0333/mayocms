import { writeFileSync } from 'node:fs';
import { OPENAPI_FILE, buildOpenApi, openApiJson } from '../src/server/http/openapi.js';

writeFileSync(OPENAPI_FILE, openApiJson(buildOpenApi()));
console.log(`Wrote ${OPENAPI_FILE}`);
