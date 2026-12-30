import type { FontFamilyKey } from '../shared/fonts';

export interface AdminUser {
  id: string;
  username: string;
  email: string;
  displayName: string;
  avatarUrl: string | null;
  role: string;
  permissions: string[];
}

export interface SiteBrandingSettings {
  siteTitle: string;
  siteTagline: string;
  brandName: string;
  /** Public site accent colour. */
  primaryColor: string;
  /** Admin primary-button colour. */
  adminColor?: string;
  logoUrl: string;
  faviconUrl?: string;
  footerText?: string;
  /** '' = Mayo docs, 'off' = no help links, https address = own docs. */
  helpUrl?: string;
  fontFamily?: FontFamilyKey;
  postsPerPage?: number;
  blogPublic?: boolean;
  registrationOpen?: boolean;
  commentsEnabled?: boolean;
  commentModeration?: boolean;
  revisionsPerPost?: number;
  trashRetentionDays?: number;
  aiCrawlersAllowed?: boolean;
  formSubmissionRetentionDays?: number;
  embedsClickToLoad?: boolean;
  webhookAutoDisableAfter?: number;
  aiMonthlyBudgetTokens?: number;
  /** Block publishing while an image has no description and is not decorative. Default off (warning only). */
  requireAltText?: boolean;
  timezone?: string;
  dateFormat?: string;
}

export interface ManagedUser {
  id: string;
  username: string;
  email: string;
  displayName: string;
  avatarUrl: string | null;
  roleId: string;
  status: 'active' | 'suspended' | 'pending';
  createdAt: string;
}

export interface RoleOption {
  id: string;
  name: string;
  description: string | null;
  isSystem: boolean;
  permissions?: string[];
  userCount?: number;
}

export type CustomFieldType =
  | 'text'
  | 'textarea'
  | 'number'
  | 'boolean'
  | 'date'
  | 'image'
  | 'select'
  | 'multiselect'
  | 'relation'
  | 'media'
  | 'repeater'
  | 'json';

export interface CustomFieldDefinition {
  id: string;
  postTypeId: string;
  fieldKey: string;
  fieldLabel: string;
  fieldType: CustomFieldType;
  isRequired: boolean;
  optionsJson: string | null;
  defaultValue: string | null;
  sortOrder: number;
}

export interface CustomPostType {
  id: string;
  slug: string;
  singularName: string;
  pluralName: string;
  description: string | null;
  icon: string;
  hasArchive: boolean;
  menuPosition: number;
  supportsEditor: boolean;
  supportsThumbnail: boolean;
  supportsExcerpt: boolean;
  supportsCustomFields: boolean;
  fields: CustomFieldDefinition[];
  postCount?: number;
}

export interface ContentPostItem {
  id: string;
  postTypeSlug: string;
  title: string;
  slug: string;
  excerpt: string | null;
  contentBlocks: Array<Record<string, unknown>>;
  status: 'draft' | 'published' | 'scheduled' | 'archived' | 'trash';
  author: { id: string; displayName: string };
  publishedAt: string | null;
  createdAt: string;
  updatedAt: string;
  customFields: Record<string, unknown>;
}

export interface MediaAsset {
  id: string;
  fileName: string;
  originalName: string;
  mimeType: string;
  fileSize: number;
  width: number | null;
  height: number | null;
  altText: string | null;
  url: string;
  variants: {
    thumbnail?: string;
    medium?: string;
    large?: string;
  };
  focalPoint?: { x: number; y: number } | null;
  folderId?: string | null;
  decorative?: boolean;
  title?: string | null;
  caption?: string | null;
  description?: string | null;
  checksum?: string | null;
  duplicateOf?: string | null;
  /** When the file was moved to the trash, or null while it is in the library. */
  deletedAt?: string | null;
  createdAt: string;
}

export interface PostRevision {
  id: string;
  postId: string;
  title: string;
  contentBlocks: Array<Record<string, unknown>>;
  author: { id: string; displayName: string };
  createdAt: string;
}
