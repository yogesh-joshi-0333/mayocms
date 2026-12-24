// Runs before `npm run build` / `npm start` / `npm run dev` (pre-scripts). Plain old JavaScript on
// purpose, so it works on any Node version and can explain the problem instead of a later crash.
var supported = { 24: 11, 26: 13 }; // LTS line: first LTS minor; keep in sync with package.json "engines"
var parts = process.versions.node.split('.').map(Number);
var ok = parts[1] >= supported[parts[0]];
if (!ok) {
  console.error(
    '\nMayo needs Node.js 24 (24.11 or newer) or 26 (26.13 or newer). This terminal is using Node ' + process.version + '.\n' +
      '  With nvm:  nvm install 26 && nvm use 26\n' +
      '  Then run:  npm install, then npm run build, then npm start\n'
  );
  process.exit(1);
}
