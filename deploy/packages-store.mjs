// Where added themes and plugins are kept on a host with no lasting disk (Vercel, Amplify). Shared by both, so the
// rule is one rule: with a database and a secret key of 32+ characters they live in the database, signed with the key;
// without them the folders are read-only and installing is refused.
export function applyPackagesStore(env) {
  if (env.DATABASE_URL && (env.MAYO_SECRET_KEY ?? '').trim().length >= 32) env.MAYO_PACKAGES_STORE ??= 'db';
  if (env.MAYO_PACKAGES_STORE !== 'db') env.MAYO_PACKAGES_READONLY ??= '1';
}
