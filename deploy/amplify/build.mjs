// Packs the built core, installs it without dev dependencies in a stage folder, and wraps that for Amplify.
import { execSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';

const stage = 'dist/amplify-stage';
const run = (command, cwd = '.') => execSync(command, { cwd, stdio: 'inherit' });
rmSync(stage, { recursive: true, force: true });
mkdirSync(stage, { recursive: true });
run(`npm pack --workspace=packages/core --ignore-scripts --pack-destination ${stage}`);
const pack = readdirSync(stage).find((f) => f.endsWith('.tgz'));
writeFileSync(`${stage}/package.json`, JSON.stringify({ name: 'mayo-amplify', private: true, type: 'module' }));
copyFileSync('deploy/amplify/server.mjs', `${stage}/server.mjs`);
copyFileSync('deploy/packages-store.mjs', `${stage}/packages-store.mjs`);
run(`npm install ./${pack} @aws-amplifygen3/db-js@1.0.0 --omit=dev --no-audit --no-fund`, stage);
rmSync(`${stage}/${pack}`);
run(`npx --yes @aws-amplifygen3/adapter-nodejs@1.0.1 build ${stage} --entrypoint server.mjs --no-trace --output-dir .amplify`);
// The adapter writes inside the stage folder; Amplify reads it from the project root.
rmSync('.amplify', { recursive: true, force: true });
renameSync(`${stage}/.amplify`, '.amplify');
