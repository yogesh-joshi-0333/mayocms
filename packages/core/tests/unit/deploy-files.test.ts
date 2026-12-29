import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..', '..', '..', '..');
const read = (file: string) => readFileSync(resolve(root, file), 'utf8');
const rootScripts = (JSON.parse(read('package.json')) as { scripts: Record<string, string> }).scripts;

describe('one-click deploy files', () => {
  it('render.yaml builds and starts with scripts that exist, and keeps secrets out of the file', () => {
    const yaml = read('render.yaml');
    expect(yaml).toContain('buildCommand: npm ci && npm run build');
    expect(yaml).toContain('startCommand: npm start');
    expect(rootScripts.build).toBeTruthy();
    expect(rootScripts.start).toBeTruthy();
    // The database address is pasted in the dashboard; the setup code is generated there. Neither is written here.
    expect(yaml).toMatch(/key: DATABASE_URL\s+sync: false/);
    expect(yaml).toMatch(/key: MAYO_SETUP_TOKEN\s+generateValue: true/);
    expect(yaml).not.toMatch(/postgres(ql)?:\/\/|mysql:\/\//i);
  });

  it('vercel.json points at functions that exist and has no more than a daily cron (the free plan refuses more)', () => {
    const config = JSON.parse(read('vercel.json')) as {
      buildCommand: string;
      functions: Record<string, { includeFiles: string }>;
      crons: Array<{ path: string; schedule: string }>;
    };
    for (const file of Object.keys(config.functions)) expect(() => read(file)).not.toThrow();
    // A function cannot build or keep a theme: the free themes are compiled during the deployment and shipped with it.
    expect(config.buildCommand).toBe('npm run build && node scripts/vercel-themes.mjs && node scripts/vercel-setup-code.mjs');
    expect(() => read('scripts/vercel-themes.mjs')).not.toThrow();
    expect(config.functions['api/index.mjs']!.includeFiles).toMatch(/themes\/\*\*/);
    expect(config.functions['api/index.mjs']!.includeFiles).toContain('package.json'); // themes import "mayocms/theme"
    for (const cron of config.crons) {
      const [minute, hour, dayOfMonth] = cron.schedule.split(' ');
      expect(minute).toMatch(/^\d+$/); // one fixed minute and hour: at most once a day
      expect(hour).toMatch(/^\d+$/);
      expect(dayOfMonth).toBeDefined();
      expect(() => read(`api${cron.path.replace(/^\/api/, '')}.mjs`)).not.toThrow();
    }
  });

  it('Vercel deploys main only, so pull requests get no Vercel check and use no free-plan deployments', () => {
    expect((JSON.parse(read('vercel.json')) as { git: unknown }).git).toEqual({ deploymentEnabled: { '**': false, main: true } });
  });

  it('api/_boot.mjs imports Mayo by whole paths, or Vercel leaves every package out of the function', () => {
    const boot = read('api/_boot.mjs');
    expect(boot).toContain("import('../packages/core/dist/server/app.js')");
    expect(boot).not.toMatch(/import\(`/);
  });

  it('the Deploy to Vercel buttons are the same and add a database and a public file store', () => {
    const link = (file: string) => /https:\/\/vercel\.com\/new\/clone\?[^)\s]+/.exec(read(file))?.[0];
    const button = link('README.md');
    expect(button).toBe(link('docs/site/src/content/docs/deploy/vercel.mdx'));
    const params = new URL(button!).searchParams;
    expect(params.get('env')).toBeNull(); // no secret fields: the setup code comes from the build log
    expect(JSON.parse(params.get('stores')!)).toEqual([
      { type: 'integration', integrationSlug: 'neon', productSlug: 'neon', protocol: 'storage' },
      { type: 'blob', access: 'public' },
    ]);
  });

  describe('container and platform templates', () => {
    const healthPath = '/api/v1/setup/health';
    const defaultPort = /PORT: z\.coerce\.number\(\)[^\n]*\.default\((\d+)\)/.exec(read('packages/core/src/server/config/env.ts'))?.[1];
    const secretLike = /postgres(ql)?:\/\/[^$\s]*:[^$\s{]+@|mysql:\/\/[^$\s]*:[^$\s{]+@|sk_live_|sk_test_|BEGIN [A-Z ]*PRIVATE KEY/;

    it('knows the app port and the health route', () => {
      expect(defaultPort).toBe('4444');
      expect(read('packages/core/src/server/routes/setup.ts')).toContain(`GET ${healthPath}`);
    });

    it('Dockerfile builds with real scripts, runs as a non-root user and keeps site data in /data', () => {
      const docker = read('Dockerfile');
      expect(docker).toMatch(/^FROM node:26[-.\w]*/m);
      expect(docker).toContain('npm ci');
      expect(docker).toContain('npm run build');
      // The entrypoint makes the encryption key in /data on first start, then runs `npm start`.
      expect(docker).toMatch(/CMD \["node", "deploy\/docker-entrypoint\.mjs"\]/);
      expect(read('deploy/docker-entrypoint.mjs')).toContain("'npm', ['start']");
      expect(rootScripts.build).toBeTruthy();
      expect(rootScripts.start).toBeTruthy();
      // The last USER line decides who runs the app: never root.
      const users = [...docker.matchAll(/^USER\s+(\S+)/gm)].map((m) => m[1]);
      expect(users.length).toBeGreaterThan(0);
      expect(users.at(-1)).not.toMatch(/^(root|0)$/);
      expect(docker).toMatch(/MAYO_SITE_DIR=\/data/);
      expect(docker).toMatch(/HOST=0\.0\.0\.0/);
      expect(docker).toMatch(/VOLUME \["\/data"\]/);
      expect(docker).toContain(`EXPOSE ${defaultPort}`);
      expect(docker).toContain(healthPath);
      expect(docker).not.toMatch(secretLike);
    });

    it('.dockerignore keeps local data, builds and secrets out of the image', () => {
      const lines = read('.dockerignore').split(/\r?\n/).map((l) => l.trim());
      for (const entry of ['.git', '**/node_modules', '**/dist', 'site', '**/.env']) expect(lines).toContain(entry);
    });

    it('docker-compose.yml runs Mayo with Postgres, takes secrets from the environment and mounts /data', () => {
      const compose = read('docker-compose.yml');
      expect(compose).toMatch(/^\s+mayo:\s*$/m);
      expect(compose).toMatch(/^\s+db:\s*$/m);
      expect(compose).toMatch(/image: postgres:\d+/);
      expect(compose).toContain(`"${defaultPort}:${defaultPort}"`);
      expect(compose).toContain(':/data');
      expect(compose).toMatch(/POSTGRES_PASSWORD: \$\{POSTGRES_PASSWORD:\?/);
      // The setup code is optional: when empty Mayo makes one and prints it.
      expect(compose).toMatch(/MAYO_SETUP_TOKEN: \$\{MAYO_SETUP_TOKEN:-\}/);
      expect(compose).not.toMatch(secretLike);
    });

    it('docker-compose.quick.yml needs no variables, keeps data in a volume and offers Caddy only as an option', () => {
      const compose = read('docker-compose.quick.yml');
      expect(compose).not.toMatch(/\$\{[A-Z_]+:\?(?!set SITE_ADDRESS)/); // nothing is required, except the name for HTTPS
      expect(compose).toContain('mayo-data:/data');
      expect(compose).toContain(`:${defaultPort}:${defaultPort}"`);
      expect(compose).toMatch(/image: caddy:\d+\s+profiles: \["https"\]/);
      expect(compose).not.toMatch(secretLike);
    });

    it('every hosted template keeps the encryption key and the real visitor address, and the quick HTTPS setup can close the plain port', () => {
      expect(read('render.yaml')).toMatch(/key: MAYO_SECRET_KEY\s+generateValue: true/);
      expect(read('render.yaml')).toMatch(/key: TRUST_PROXY\s+value: "1"/);
      expect(read('.do/app.yaml')).toMatch(/key: MAYO_SECRET_KEY\n\s+type: SECRET/);
      expect(read('.do/app.yaml')).toMatch(/key: TRUST_PROXY\n\s+value: "1"/);
      expect(read('fly.toml')).toMatch(/^\s*TRUST_PROXY = "1"/m);
      expect(read('fly.toml')).toContain('MAYO_SECRET_KEY');
      expect(read('docker-compose.quick.yml')).toContain('"${MAYO_BIND:-0.0.0.0}:4444:4444"');
      expect(read('docs/site/src/content/docs/deploy/docker.mdx')).toContain('MAYO_BIND=127.0.0.1');
    });

    it('the Docker workflow starts the image with no settings, checks restart and publishes only when switched on', () => {
      const wf = read('.github/workflows/docker.yml');
      expect(wf).toContain('/setup');
      expect(wf).toContain('docker restart');
      // The /data/.env workflow key check lands with the workflow file itself;
      // the entrypoint behaviour is covered by docker-entrypoint.test.ts.
      expect(read('Dockerfile')).toContain('deploy/docker-entrypoint.mjs');
      expect(wf).toMatch(/vars\.DOCKER_PUBLISH_ENABLED == 'true'/);
      expect(wf).toMatch(/linux\/amd64,linux\/arm64/);
    });

    it('fly.toml uses the Dockerfile, the app port, the health route and a /data volume, with no secrets', () => {
      const fly = read('fly.toml');
      expect(fly).toMatch(/dockerfile = "Dockerfile"/);
      expect(fly).toContain(`internal_port = ${defaultPort}`);
      expect(fly).toContain(`path = "${healthPath}"`);
      expect(fly).toMatch(/destination = "\/data"/);
      expect(fly).not.toMatch(/^\s*(DATABASE_URL|MAYO_SETUP_TOKEN)\s*=/m); // set with `fly secrets set`
      expect(fly).not.toMatch(secretLike);
    });

    it('railway.json builds the Dockerfile and checks the health route', () => {
      const railway = JSON.parse(read('railway.json')) as {
        build: { builder: string; dockerfilePath: string };
        deploy: { healthcheckPath: string };
      };
      expect(railway.build.builder).toBe('DOCKERFILE');
      expect(() => read(railway.build.dockerfilePath)).not.toThrow();
      expect(railway.deploy.healthcheckPath).toBe(healthPath);
      expect(read('railway.json')).not.toMatch(/DATABASE_URL/);
    });

    it('.do/app.yaml builds and starts with real scripts, matches port and health route, and holds no secret values', () => {
      const app = read('.do/app.yaml');
      expect(app).toContain('build_command: npm ci && npm run build');
      expect(app).toContain('run_command: npm start');
      expect(app).toContain(`http_port: ${defaultPort}`);
      expect(app).toContain(`http_path: ${healthPath}`);
      // Secrets are declared without a value and filled in on the dashboard.
      for (const key of ['DATABASE_URL', 'MAYO_SETUP_TOKEN']) {
        const block = new RegExp(`key: ${key}\\n(\\s+\\w+: .*\\n?)*`).exec(app)?.[0] ?? '';
        expect(block).toContain('type: SECRET');
        expect(block).not.toMatch(/\bvalue:/);
      }
      expect(app).not.toMatch(secretLike);
    });

    it('every target has a docs page in the sidebar that says it is not tested live', () => {
      const sidebar = read('docs/site/astro.config.mjs');
      for (const page of ['docker', 'fly', 'railway', 'digitalocean']) {
        expect(sidebar).toContain(`slug: 'deploy/${page}'`);
        expect(read(`docs/site/src/content/docs/deploy/${page}.mdx`)).toMatch(/not tested on a live/);
      }
    });
  });
});


describe('server setup script (deploy/server/setup.sh)', () => {
  const script = read('deploy/server/setup.sh');

  it('checks the Node download, runs as an unprivileged user and keeps the settings file private', () => {
    expect(script).toContain('sha256sum -c');
    expect(script).toContain('SHASUMS256.txt');
    expect(script).toContain('User=mayo');
    expect(script).toMatch(/chmod 600 "\$ENVFILE"/);
    expect(script).toContain('NoNewPrivileges=true');
  });

  it('never prints the secret key and does not replace existing settings on a second run', () => {
    expect(script).not.toMatch(/echo[^\n]*MAYO_SECRET_KEY[^\n]*\$\(grep/);
    expect(script).not.toMatch(/cut -d= -f2[^\n]*SECRET/);
    expect(script).toMatch(/if \[ ! -f "\$ENVFILE" \]/); // keys are made once
    expect(script).toContain('/dev/urandom');
  });

  it('adds swap on small servers and puts Caddy in front for HTTPS', () => {
    expect(script).toContain('swapon');
    expect(script).toContain('reverse_proxy 127.0.0.1');
  });

  it('a second run without a domain keeps the domain already in .env, and .env stays owned by mayo', () => {
    // sed -i as root would otherwise leave .env owned by root (mode 600: mayo could not read its own keys).
    expect(script).toMatch(/sed -i '\/\^SITE_URL=\/d' "\$ENVFILE"[\s\S]*chown mayo:mayo "\$ENVFILE"; chmod 600 "\$ENVFILE"/);
    expect(script).toContain("grep '^SITE_URL=https://' \"$ENVFILE\"");
  });
});

describe('Amplify and AWS guides (HO15, HO9)', () => {
  it('Amplify server comment and guide name the scheduled-jobs address instead of saying jobs cannot run', () => {
    expect(read('deploy/amplify/server.mjs')).not.toContain('uploads and uploads');
    const guide = read('docs/site/src/content/docs/deploy/amplify.mdx');
    expect(guide).toContain('CRON_SECRET');
    expect(guide).toContain('POST /api/v1/jobs/run');
    expect(guide).not.toContain('Scheduled posts and plugin jobs** do not run');
    expect(read('docs/site/src/content/docs/deploy/index.mdx')).not.toMatch(/Amplify[^\n]*Do not run/);
  });

  it('the AWS guide ends with the live check script', () => {
    expect(read('docs/site/src/content/docs/deploy/aws.mdx')).toContain('scripts/host-check.mjs https://example.com');
  });
});
