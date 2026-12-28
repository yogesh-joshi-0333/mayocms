> **Historical (archived 2026-12-28).** This file is part of Mayo's original planning notes and is no longer kept up to date, so it may not match the code. Current docs: [AGENTS.md](../../../AGENTS.md), [docs/TASKS.md](../../TASKS.md) and https://mayo.devyogesh.com/docs. Where they disagree, the code wins.

# Component Design Specification (component-design.md)

**Project Name**: Mayo  
**Document Version**: 1.0.0  
**Last Updated**: 2026-11-25  

This document details the internal design of each major software component in Mayo, including its interfaces, dependencies, data ownership boundaries, and failure handling mechanisms.

---

## 1. Component Decomposition Matrix

| Component Name | Primary Module Path | Responsibilities | Core Dependencies | Owned Data Entities |
| :--- | :--- | :--- | :--- | :--- |
| **HttpServer** | `src/server/server.ts` | Process lifecycle, HTTP listener, middleware orchestration | Express.js, `@astrojs/node` | Server config |
| **InstallerService** | `src/server/services/installer/` | Setup wizard state, system health checks, database seeding | Drizzle ORM, `better-sqlite3` | `installed.lock` |
| **AuthService** | `src/server/services/auth/` | Credentials verification, Argon2 hashing, session creation | `argon2`, `cookie-parser`, Zod | `users`, `sessions`, `roles` |
| **SchemaService** | `src/server/services/schema/` | Custom Post Types & Custom Field definitions (ACF) | Drizzle ORM, Zod | `custom_post_types`, `custom_field_definitions` |
| **ContentService** | `src/server/services/content/` | Post CRUD, TipTap block tree validation, revisions | Mayo allowlist sanitiser, Drizzle ORM | `posts`, `post_revisions`, `post_meta` |
| **MediaService** | `src/server/services/media/` | File uploads, MIME-type sniffing, WebP generation | `multer`, `sharp`, `uuid` | `media_assets` |
| **PluginEngine** | `src/server/services/plugins/` | Plugin discovery, manifest validation, Hook/Filter bus | Node `EventEmitter` | `plugins`, active hooks |
| **ThemeRenderer** | `src/client/` | Astro SSR layouts, template routing, block component render | Astro, React/Preact (Islands) | Public HTML output |

---

## 2. Component Interfaces & Contracts

### A. AuthService Interface
```typescript
export interface IAuthService {
  authenticate(credentials: LoginCredentials): Promise<AuthSessionResult>;
  validateSession(sessionId: string): Promise<UserSession | null>;
  terminateSession(sessionId: string): Promise<void>;
  hashPassword(plaintext: string): Promise<string>;
  verifyPassword(hash: string, plaintext: string): Promise<boolean>;
  hasPermission(userId: string, requiredPermission: string): Promise<boolean>;
}
```

### B. SchemaService Interface
```typescript
export interface ISchemaService {
  registerPostType(definition: CreatePostTypeInput): Promise<CustomPostType>;
  getPostType(slug: string): Promise<CustomPostType | null>;
  listPostTypes(): Promise<CustomPostType[]>;
  attachCustomField(fieldDef: CreateCustomFieldInput): Promise<CustomFieldDefinition>;
  getCustomFieldsForType(postTypeId: string): Promise<CustomFieldDefinition[]>;
  validateFields(postTypeSlug: string, fields: Record<string, unknown>): ValidationResult;
}
```

### C. ContentService Interface
```typescript
export interface IContentService {
  createPost(input: CreatePostInput, authorId: string): Promise<PostRecord>;
  updatePost(id: string, input: UpdatePostInput): Promise<PostRecord>;
  publishPost(id: string): Promise<PostRecord>;
  getPostBySlug(postType: string, slug: string): Promise<RenderablePost | null>;
  listPosts(query: PostQueryOptions): Promise<PaginatedResult<PostSummary>>;
  createRevision(postId: string, blocks: BlockTree): Promise<PostRevision>;
  rollbackToRevision(postId: string, revisionId: string): Promise<PostRecord>;
}
```

### D. PluginEngine Interface
```typescript
export interface IPluginEngine {
  loadPlugins(pluginsDirectory: string): Promise<void>;
  registerAction(action: string, handler: HookHandler, priority?: number): void;
  doAction(action: string, payload?: unknown): Promise<void>;
  registerFilter<T>(filter: string, handler: FilterHandler<T>, priority?: number): void;
  applyFilters<T>(filter: string, initialValue: T, context?: unknown): Promise<T>;
  getActivePlugins(): PluginManifest[];
}
```

---

## 3. Inter-Component Communication

```
  +------------------+         Invokes Hook          +--------------------+
  |  ContentService  | ----------------------------> |    PluginEngine    |
  +------------------+                               +--------------------+
           |                                                    |
           | Queries/Saves                                      | Injects Actions
           v                                                    v
  +------------------+                               +--------------------+
  |   Drizzle ORM    | <---------------------------- | Custom Extenders   |
  +------------------+         Database Queries      +--------------------+
           ^
           | Reads Post Data directly (zero HTTP overhead)
           |
  +------------------+
  |  ThemeRenderer   |
  |   (Astro SSR)    |
  +------------------+
```

* **In-Memory Service Invocations**: Astro SSR pages call `ContentService` directly through TypeScript module imports. No loopback HTTP calls (`fetch("http://localhost:4444/api/...")`) are permitted internally.
* **Synchronous & Asynchronous Hook Bus**: The `PluginEngine` coordinates events via an internal Promise-aware dispatcher, executing registered action handlers sequentially by priority (1 to 100, default 10).

---

## 4. Failure Handling & Resilience

* **Database Connection Failures**: If SQLite encounters a lock timeout, `better-sqlite3` retries up to 5,000ms before returning `DATABASE_LOCKED`. For external PostgreSQL/MySQL connections, an automatic 3-attempt exponential backoff is enforced.
* **Plugin Execution Crashes**: Hook and filter executions are wrapped in individual `try/catch` boundaries. If a third-party plugin throws an exception during `beforePostSave`, the error is logged to the structured logger, a health warning is recorded, and the core post-save transaction continues safely.
* **Media Processing Errors**: If Sharp fails to decode or compress an uploaded image (e.g., corrupt file buffer), the transaction rolls back, temporary upload artifacts are unlinked, and the client receives `422 Unprocessable Entity` with `MEDIA_INVALID_FORMAT`.
