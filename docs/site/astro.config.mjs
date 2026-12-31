// @ts-check
import { defineConfig } from 'astro/config';
import starlight from '@astrojs/starlight';

// Static site. Deployed to https://mayo.devyogesh.com/docs/ (plain files, works on shared hosting).
export default defineConfig({
  site: 'https://mayo.devyogesh.com',
  base: '/docs',
  trailingSlash: 'always',
  integrations: [
    starlight({
      title: 'Mayo Docs',
      // Site-wide beta notice on every page.
      components: { Banner: './src/components/BetaBanner.astro' },
      description: 'Mayo: WordPress, rebuilt in modern JavaScript. One Node.js process, SQLite, Astro themes and sandboxed plugins.',
      logo: { src: './src/assets/logo.svg' },
      social: [{ icon: 'github', label: 'GitHub', href: 'https://github.com/yogesh-joshi-0333/mayocms' }],
      editLink: { baseUrl: 'https://github.com/yogesh-joshi-0333/mayocms/edit/main/docs/site/' },
      customCss: ['./src/styles/custom.css'],
      // Image shown when a docs page is shared (the file is part of the homepage).
      head: [
        { tag: 'meta', attrs: { property: 'og:image', content: 'https://mayo.devyogesh.com/img/og.png' } },
        { tag: 'meta', attrs: { name: 'twitter:image', content: 'https://mayo.devyogesh.com/img/og.png' } },
      ],
      sidebar: [
        {
          label: 'Start here',
          items: [
            { label: 'Getting started', slug: 'getting-started' },
            { label: 'Install Mayo', slug: 'install' },
            { label: 'The setup wizard', slug: 'install/setup-wizard' },
            { label: 'Project structure', slug: 'basics/project-structure' },
          ],
        },
        {
          label: 'Using Mayo',
          items: [
            { label: 'The admin', slug: 'basics/admin' },
            { label: 'Users and roles', slug: 'basics/users-and-roles' },
            { label: 'Import from WordPress', slug: 'guides/wordpress-import' },
            { label: 'Edit your homepage, menu and footer', slug: 'guides/edit-your-site' },
            { label: 'Backups', slug: 'guides/backups' },
            { label: 'Upgrading Mayo', slug: 'guides/upgrading' },
            { label: 'Payments', slug: 'guides/payments' },
            { label: 'Cookbook: 30 quick answers', slug: 'guides/cookbook' },
            { label: 'Privacy, terms and refund templates', slug: 'guides/legal-templates' },
            { label: 'Security', slug: 'basics/security' },
          ],
        },
        {
          label: 'The standard',
          items: [{ label: 'Theme and plugin standard', slug: 'develop/theme-plugin-standard' }],
        },
        {
          label: 'Themes',
          items: [
            { label: 'Themes overview', slug: 'themes' },
            { label: 'HTML template themes', slug: 'themes/html-templates' },
            { label: 'Build a theme in 30 minutes', slug: 'themes/build-a-theme' },
            { label: 'Astro themes', slug: 'themes/astro' },
            { label: 'Visual editor', slug: 'themes/visual-editor' },
            { label: 'Theme data API', slug: 'themes/data-api' },
          ],
        },
        {
          label: 'Plugins',
          items: [
            { label: 'Plugins overview', slug: 'plugins' },
            { label: 'Your first plugin in 30 minutes', slug: 'plugins/first-plugin' },
            { label: 'Build a plugin', slug: 'plugins/build' },
            { label: 'Hooks and filters', slug: 'plugins/hooks-and-filters' },
            { label: 'Capabilities and roles', slug: 'plugins/capabilities-and-roles' },
            { label: 'Admin pages and settings', slug: 'plugins/admin-pages' },
            { label: 'Post types and models', slug: 'plugins/content-and-models' },
            { label: 'Public pages and shortcodes', slug: 'plugins/pages-and-shortcodes' },
            { label: 'Schedules, email and more', slug: 'plugins/schedules-and-mail' },
            { label: 'Package and publish', slug: 'plugins/package-and-publish' },
            { label: 'Test your plugin', slug: 'plugins/testing' },
            { label: 'Review guidelines', slug: 'plugins/review-guidelines' },
          ],
        },
        {
          label: 'Free plugins',
          items: [
            { label: 'Mayo SEO', slug: 'plugins/free/mayo-seo' },
            { label: 'Social Share', slug: 'plugins/free/social-share' },
            { label: 'Related Posts', slug: 'plugins/free/related-posts' },
          ],
        },
        {
          label: 'Build apps with Mayo',
          items: [
            { label: 'Configuration', slug: 'develop/configuration' },
            { label: 'Routes and controllers', slug: 'develop/routes-and-controllers' },
            { label: 'Model Builder', slug: 'develop/models' },
            { label: 'No-code routes', slug: 'develop/no-code-routes' },
            { label: 'Databases', slug: 'develop/databases' },
          ],
        },
        {
          label: 'AI',
          items: [
            { label: 'AI features', slug: 'ai' },
          ],
        },
        {
          label: 'Deploy',
          items: [
            { label: 'Deploy your site', slug: 'deploy' },
            { label: 'Deploy on Vercel', slug: 'deploy/vercel' },
            { label: 'Deploy on Render', slug: 'deploy/render' },
            { label: 'Deploy on AWS Amplify', slug: 'deploy/amplify' },
            { label: 'Deploy on an AWS server', slug: 'deploy/aws' },
            { label: 'Reverse proxy and HTTPS', slug: 'deploy/reverse-proxy' },
            { label: 'Deploy with Docker', slug: 'deploy/docker' },
            { label: 'Deploy on Fly.io', slug: 'deploy/fly' },
            { label: 'Deploy on Railway', slug: 'deploy/railway' },
            { label: 'Deploy on DigitalOcean', slug: 'deploy/digitalocean' },
          ],
        },
        {
          label: 'Reference',
          items: [
            { label: 'CLI', slug: 'reference/cli' },
            { label: 'REST API', slug: 'reference/rest-api' },
            { label: 'Plugin API', slug: 'reference/plugin-api' },
            { label: 'Marketplace packages', slug: 'reference/marketplace' },
            { label: 'Versions and support', slug: 'reference/versions-and-support' },
            { label: 'Security advisories', slug: 'reference/security-advisories' },
          ],
        },
      ],
    }),
  ],
});
