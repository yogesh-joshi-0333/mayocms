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
            { label: 'Backups', slug: 'guides/backups' },
          ],
        },
        {
          label: 'Themes',
          items: [
            { label: 'Themes overview', slug: 'themes' },
            { label: 'HTML template themes', slug: 'themes/html-templates' },
            { label: 'Astro themes', slug: 'themes/astro' },
            { label: 'Theme data API', slug: 'themes/data-api' },
          ],
        },
        {
          label: 'Plugins',
          items: [
            { label: 'Plugins overview', slug: 'plugins' },
            { label: 'Build a plugin', slug: 'plugins/build' },
            { label: 'Hooks and filters', slug: 'plugins/hooks-and-filters' },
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
          ],
        },
        {
          label: 'Reference',
          items: [
            { label: 'CLI', slug: 'reference/cli' },
            { label: 'REST API', slug: 'reference/rest-api' },
            { label: 'Plugin API', slug: 'reference/plugin-api' },
            { label: 'Marketplace packages', slug: 'reference/marketplace' },
          ],
        },
      ],
    }),
  ],
});
