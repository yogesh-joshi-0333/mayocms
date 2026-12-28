/**
 * @module services/installer/seeder.ts
 * @description Seeds initial RBAC roles, permissions, Super Admin user, and white-label site settings.
 *
 * Related: TASK-104, FR-INST-003, modules/visual-installer.md
 */

import { randomUUID } from 'node:crypto';
import { schemaFor, type MayoDB } from '../../db/client.js';
import { eq } from 'drizzle-orm';
import { execGet, execRun, execTransaction } from '../../db/async-adapter.js';
import { hashPassword } from '../auth/password.js';

export interface SeedInstallOptions {
  siteTitle: string;
  tagline?: string;
  /** IANA time zone for the site; UTC when omitted. */
  timezone?: string;
  adminUsername: string;
  adminEmail: string;
  adminPassword: string;
  branding?: {
    brandName?: string;
    logoUrl?: string;
    primaryColor?: string;
  };
}

export const DEFAULT_ROLES = [
  {
    id: 'super-admin',
    name: 'Super Administrator',
    description: 'Full unrestricted access to all platform settings, plugins, and content.',
    isSystem: true,
  },
  {
    id: 'admin',
    name: 'Administrator',
    description: 'Manages site content, users, media, and appearance.',
    isSystem: true,
  },
  {
    id: 'editor',
    name: 'Editor',
    description: 'Can publish and manage all posts, pages, and media.',
    isSystem: true,
  },
  {
    id: 'author',
    name: 'Author',
    description: 'Can write, edit, and publish their own posts.',
    isSystem: true,
  },
  {
    id: 'contributor',
    name: 'Contributor',
    description: 'Can write and submit own posts for review (pending), cannot publish.',
    isSystem: true,
  },
  {
    id: 'subscriber',
    name: 'Subscriber',
    description: 'Read-only member profile access.',
    isSystem: true,
  },
] as const;

export const DEFAULT_PERMISSIONS = [
  { id: 'posts:read', description: 'Read posts and pages' },
  { id: 'posts:create', description: 'Create new posts and pages' },
  { id: 'posts:update', description: 'Update existing posts and pages' },
  { id: 'posts:delete', description: 'Delete posts and pages' },
  { id: 'posts:publish', description: 'Publish or unpublish content' },
  { id: 'posts:edit-others', description: "Edit, publish-manage and see every user's posts, not just your own" },
  { id: 'terms:manage', description: 'Rename, merge, reorder and delete categories, tags and other terms' },
  { id: 'media:read', description: 'Browse the media library' },
  { id: 'media:upload', description: 'Upload and manage media assets' },
  { id: 'media:delete', description: 'Delete media assets' },
  { id: 'schema:manage', description: 'Create and modify Custom Post Types and Fields' },
  { id: 'users:manage', description: 'Create, edit, and assign roles to users' },
  { id: 'settings:manage', description: 'Modify white-label branding and global settings' },
  { id: 'settings:server', description: 'See and change server settings (site address, email, storage, limits); can redirect password-reset mail' },
  { id: 'plugins:manage', description: 'Install, activate, and configure plugins' },
  { id: 'comments:moderate', description: 'Review, approve, edit and delete comments from everyone' },
  { id: 'forms:manage', description: "Build forms and read everyone's form submissions" },
  { id: 'audit:read', description: 'Read, check and export the audit log' },
  { id: 'payments:manage', description: 'View orders and refund payments' },
] as const;

export const ROLE_PERMISSION_MATRIX: Record<string, readonly string[]> = {
  'super-admin': DEFAULT_PERMISSIONS.map((p) => p.id),
  admin: DEFAULT_PERMISSIONS.filter((p) => p.id !== 'plugins:manage' && p.id !== 'settings:server').map((p) => p.id),
  editor: [
    'posts:read',
    'posts:create',
    'posts:update',
    'posts:delete',
    'posts:publish',
    'posts:edit-others',
    'terms:manage',
    'media:read',
    'media:upload',
    'media:delete',
    'comments:moderate',
    'forms:manage',
  ],
  author: ['posts:read', 'posts:create', 'posts:update', 'posts:publish', 'media:read', 'media:upload'],
  contributor: ['posts:read', 'posts:create', 'posts:update', 'media:read'],
  subscriber: ['posts:read'],
};

/**
 * Seeds initial roles, permissions, Super Admin user, and site settings in a single transaction.
 */
export async function seedInitialDatabase(
  db: MayoDB,
  options: SeedInstallOptions
): Promise<{ adminUserId: string }> {
  const passwordHash = await hashPassword(options.adminPassword);
  let adminUserId: string = randomUUID();
  const nowIso = new Date().toISOString();

  await execTransaction(db, async (tx) => {
    const {
      customPostTypes,
      forms,
      menus,
      permissions,
      posts,
      postTerms,
      rolePermissions,
      roles,
      siteSettings,
      taxonomies,
      terms,
      users,
    } = schemaFor(tx);
    for (const role of DEFAULT_ROLES) {
      await execRun(tx.insert(roles)
        .values({
          id: role.id,
          name: role.name,
          description: role.description,
          isSystem: role.isSystem,
        })
        .onConflictDoNothing());
    }

    for (const perm of DEFAULT_PERMISSIONS) {
      await execRun(tx.insert(permissions)
        .values({
          id: perm.id,
          description: perm.description,
        })
        .onConflictDoNothing());
    }

    for (const [roleId, permIds] of Object.entries(ROLE_PERMISSION_MATRIX)) {
      for (const permissionId of permIds) {
        await execRun(tx.insert(rolePermissions)
          .values({ roleId, permissionId })
          .onConflictDoNothing());
      }
    }

    // An install killed after this step is run again: keep the admin it already made.
    const adminEmail = options.adminEmail.toLowerCase();
    const existingAdmin = await execGet<{ id: string }>(
      tx.select({ id: users.id }).from(users).where(eq(users.email, adminEmail)).limit(1)
    );
    if (existingAdmin) adminUserId = existingAdmin.id;
    else await execRun(tx.insert(users)
      .values({
        id: adminUserId,
        username: options.adminUsername,
        email: options.adminEmail.toLowerCase(),
        passwordHash,
        displayName: options.adminUsername,
        roleId: 'super-admin',
        status: 'active',
        createdAt: nowIso,
        updatedAt: nowIso,
      }));

    const initialSettings: Array<{ key: string; value: string; isPublic: boolean }> = [
      { key: 'site_title', value: options.siteTitle, isPublic: true },
      { key: 'site_tagline', value: options.tagline ?? '', isPublic: true },
      {
        key: 'brand_name',
        value: options.branding?.brandName ?? options.siteTitle,
        isPublic: true,
      },
      {
        key: 'primary_color',
        value: options.branding?.primaryColor ?? '#2563eb',
        isPublic: true,
      },
      {
        key: 'logo_url',
        value: options.branding?.logoUrl ?? '',
        isPublic: true,
      },
      { key: 'posts_per_page', value: '10', isPublic: true },
      { key: 'blog_public', value: 'true', isPublic: true },
      { key: 'comments_enabled', value: 'true', isPublic: true },
      { key: 'comment_moderation', value: 'true', isPublic: false },
      { key: 'permalink_structure', value: '/:postType/:slug', isPublic: true },
      { key: 'timezone', value: options.timezone ?? 'UTC', isPublic: true },
      { key: 'date_format', value: 'YYYY-MM-DD', isPublic: true },
    ];

    for (const setting of initialSettings) {
      await execRun(tx.insert(siteSettings)
        .values({
          key: setting.key,
          value: setting.value,
          isPublic: setting.isPublic,
          updatedAt: nowIso,
        })
        .onConflictDoUpdate({
          target: siteSettings.key,
          set: { value: setting.value, updatedAt: nowIso },
        }));
    }

    // Seed built-in WordPress-compatible post types ('post' & 'page')
    const defaultPostTypes = [
      {
        id: 'cpt-post',
        slug: 'post',
        singularName: 'Post',
        pluralName: 'Posts',
        description: 'Standard blog articles and news updates',
        icon: 'file-text',
        hasArchive: true,
        menuPosition: 5,
        supportsEditor: true,
        supportsThumbnail: true,
        supportsExcerpt: true,
        supportsCustomFields: true,
        createdAt: nowIso,
      },
      {
        id: 'cpt-page',
        slug: 'page',
        singularName: 'Page',
        pluralName: 'Pages',
        description: 'Static pages such as About, Contact, or Landing Pages',
        icon: 'layout',
        hasArchive: false,
        menuPosition: 10,
        supportsEditor: true,
        supportsThumbnail: true,
        supportsExcerpt: false,
        supportsCustomFields: true,
        createdAt: nowIso,
      },
    ];

    for (const cpt of defaultPostTypes) {
      await execRun(tx.insert(customPostTypes).values(cpt).onConflictDoNothing());
    }

    // Seed sample Contact Form (for the Contact page)
    await execRun(tx.insert(forms)
      .values({
        id: 'form-contact-sample',
        name: 'Contact Us',
        slug: 'contact-us',
        fieldsJson: JSON.stringify([
          { key: 'name', label: 'Your Name', type: 'text', required: true, placeholder: 'Jane Doe' },
          { key: 'email', label: 'Email Address', type: 'email', required: true, placeholder: 'jane@example.com' },
          { key: 'message', label: 'Message', type: 'textarea', required: true, placeholder: 'How can we help?' },
        ]),
        notifyEmail: options.adminEmail.toLowerCase(),
        successMessage: 'Thank you! Your message has been received.',
        createdAt: nowIso,
        updatedAt: nowIso,
      })
      .onConflictDoNothing());

    // Seed sample Post & Pages (WordPress "Hello World" & "Sample Page" equivalent)
    const samplePosts = [
      {
        id: 'post-hello-world',
        postTypeSlug: 'post',
        title: 'Hello World! Welcome to Your New Site',
        slug: 'hello-world',
        excerpt: 'Your first sample blog post powered by Astro SSR and TipTap blocks.',
        contentBlocks: JSON.stringify([
          {
            type: 'hero',
            attrs: {
              title: `Welcome to ${options.siteTitle}`,
              subtitle: options.tagline || 'Fast, modern publishing with zero client-side JavaScript by default.',
              ctaLabel: 'Open Admin Dashboard',
              ctaUrl: '/admin',
            },
          },
          {
            type: 'heading',
            attrs: { level: 2 },
            content: [{ type: 'text', text: 'Getting Started' }],
          },
          {
            type: 'paragraph',
            content: [
              {
                type: 'text',
                text: 'This is a sample post created automatically during setup. You can edit or delete it from the Posts section in your Admin Dashboard.',
              },
            ],
          },
          {
            type: 'callout',
            attrs: { variant: 'info', title: 'Pro Tip' },
            content: [
              {
                type: 'text',
                text: 'Create Custom Post Types in Post Types & Fields, upload WebP images in the Media Library, and switch themes anytime in Appearance & Themes.',
              },
            ],
          },
        ]),
        authorId: adminUserId,
        status: 'published' as const,
        publishedAt: nowIso,
        seoTitle: null, // the theme adds the site name to the title itself
        seoDescription: 'Your first sample blog post.',
        createdAt: nowIso,
        updatedAt: nowIso,
      },
      {
        id: 'page-about',
        postTypeSlug: 'page',
        title: 'About Us',
        slug: 'about',
        excerpt: 'Learn more about our platform and mission.',
        contentBlocks: JSON.stringify([
          {
            type: 'heading',
            attrs: { level: 2 },
            content: [{ type: 'text', text: 'Our Story' }],
          },
          {
            type: 'paragraph',
            content: [
              {
                type: 'text',
                text: 'This is a sample About page. Pages are ideal for timeless content like About, Services, or Privacy Policy.',
              },
            ],
          },
          {
            type: 'blockquote',
            content: [
              {
                type: 'text',
                text: 'Simplicity is about subtracting the obvious and adding the meaningful.',
              },
            ],
          },
        ]),
        authorId: adminUserId,
        status: 'published' as const,
        publishedAt: nowIso,
        seoTitle: null, // the theme adds the site name to the title itself
        seoDescription: 'About our website.',
        createdAt: nowIso,
        updatedAt: nowIso,
      },
      {
        id: 'page-contact',
        postTypeSlug: 'page',
        title: 'Contact',
        slug: 'contact',
        excerpt: 'Get in touch with us using the embedded form below.',
        contentBlocks: JSON.stringify([
          {
            type: 'paragraph',
            content: [
              {
                type: 'text',
                text: 'Have a question? Send us a message using the form below and we will get back to you shortly.',
              },
            ],
          },
          {
            type: 'form',
            attrs: { formSlug: 'contact-us' },
          },
        ]),
        authorId: adminUserId,
        status: 'published' as const,
        publishedAt: nowIso,
        seoTitle: null, // the theme adds the site name to the title itself
        seoDescription: 'Contact us.',
        createdAt: nowIso,
        updatedAt: nowIso,
      },
    ];

    for (const sample of samplePosts) {
      await execRun(tx.insert(posts).values(sample).onConflictDoNothing());
    }

    // Seed WordPress Taxonomies (Categories & Tags) + Uncategorized term
    await execRun(tx.insert(taxonomies)
      .values([
        { id: 'tax-category', slug: 'category', name: 'Categories', hierarchical: true, createdAt: nowIso },
        { id: 'tax-post-tag', slug: 'post_tag', name: 'Tags', hierarchical: false, createdAt: nowIso },
      ])
      .onConflictDoNothing());

    await execRun(tx.insert(terms)
      .values({
        id: 'term-uncategorized',
        taxonomySlug: 'category',
        name: 'Uncategorized',
        slug: 'uncategorized',
        description: 'Default category',
        createdAt: nowIso,
      })
      .onConflictDoNothing());

    await execRun(tx.insert(postTerms)
      .values({ postId: 'post-hello-world', termId: 'term-uncategorized' })
      .onConflictDoNothing());

    // Seed Default Primary Navigation Menu
    await execRun(tx.insert(menus)
      .values({
        id: 'menu-primary',
        name: 'Primary Menu',
        slug: 'primary-menu',
        location: 'header',
        itemsJson: JSON.stringify([
          { id: 'nav-home', label: 'Home', url: '/' },
          { id: 'nav-blog', label: 'Blog', url: '/post' },
          { id: 'nav-about', label: 'About', url: '/about' },
          { id: 'nav-contact', label: 'Contact', url: '/contact' },
        ]),
        updatedAt: nowIso,
      })
      .onConflictDoNothing());
  });

  return { adminUserId };
}
