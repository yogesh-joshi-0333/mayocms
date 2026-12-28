> **Historical (archived 2026-12-28).** This file is part of Mayo's original planning notes and is no longer kept up to date, so it may not match the code. Current docs: [AGENTS.md](../../../AGENTS.md), [docs/TASKS.md](../../TASKS.md) and https://mayo.devyogesh.com/docs. Where they disagree, the code wins.

# REST API Design & Contracts (api-design.md)

**Project Name**: Mayo  
**Document Version**: 1.0.0  
**Last Updated**: 2026-11-25  

All internal and administrative communications use this REST API specification. Every endpoint resides under `/api/v1/` and adheres to canonical response and error envelopes.

---

## 1. Global Envelope Contracts

### Success Response Envelope
```json
{
  "success": true,
  "data": { ... },
  "meta": {
    "timestamp": "2026-11-25T14:30:00.000Z",
    "version": "1.0.0"
  }
}
```

### Error Response Envelope
```json
{
  "success": false,
  "error": {
    "code": "AUTH_INVALID_CREDENTIALS",
    "message": "Invalid email or password provided.",
    "details": [],
    "timestamp": "2026-11-25T14:30:00.000Z"
  }
}
```

---

## 2. Setup & Installation Endpoints (`/api/v1/setup`)

### 2.1 System Health Check
* **Endpoint**: `GET /api/v1/setup/health`
* **Auth**: None (Setup phase only)
* **Description**: Verifies Node.js version, directory write permissions, and installation lock state.
* **Success Response (200 OK)**:
```json
{
  "success": true,
  "data": {
    "isInstalled": false,
    "nodeVersion": "v20.18.0",
    "isNodeSupported": true,
    "permissions": {
      "dataDirectoryWritable": true,
      "uploadsDirectoryWritable": true
    }
  }
}
```

### 2.2 Complete Installation
* **Endpoint**: `POST /api/v1/setup/install`
* **Auth**: None (Blocked if `installed.lock` exists)
* **Input Schema (Zod)**:
```typescript
const InstallInputSchema = z.object({
  siteTitle: z.string().min(1).max(100),
  tagline: z.string().max(200).optional(),
  adminUsername: z.string().min(3).max(30).regex(/^[a-zA-Z0-9_-]+$/),
  adminEmail: z.string().email(),
  adminPassword: z.string().min(8).max(100),
  databaseType: z.enum(['sqlite', 'postgres', 'mysql']).default('sqlite'),
  databaseUrl: z.string().optional()
});
```
* **Success Response (200 OK)**:
```json
{
  "success": true,
  "data": {
    "message": "Installation completed successfully.",
    "redirectUrl": "/admin/login"
  }
}
```

---

## 3. Authentication Endpoints (`/api/v1/auth`)

### 3.1 User Login
* **Endpoint**: `POST /api/v1/auth/login`
* **Rate Limit**: 5 attempts per IP per 15 minutes
* **Request Body**:
```json
{
  "email": "admin@acme.com",
  "password": "SecurePassword!2026"
}
```
* **Success Response (200 OK)**: Sets `mayo_session` HTTP-only cookie.
```json
{
  "success": true,
  "data": {
    "user": {
      "id": "usr_7890",
      "username": "admin",
      "email": "admin@acme.com",
      "displayName": "Administrator",
      "role": "super-admin"
    }
  }
}
```

### 3.2 Current User Profile
* **Endpoint**: `GET /api/v1/auth/me`
* **Auth**: Active session cookie required
* **Success Response (200 OK)**: Returns authenticated user profile and assigned permissions.

### 3.3 User Logout
* **Endpoint**: `POST /api/v1/auth/logout`
* **Auth**: Active session cookie
* **Action**: Revokes session in `sessions` table, clears client cookie.

---

## 4. Custom Post Types & Content Endpoints (`/api/v1/content`)

### 4.1 List Posts
* **Endpoint**: `GET /api/v1/content/:postType`
* **Query Parameters**:
  * `page` (default: 1), `limit` (default: 20, max: 100)
  * `status` (`published`, `draft`, `all` — `all` requires `posts:edit` permission)
  * `search` (text search in title/content)
* **Success Response (200 OK)**:
```json
{
  "success": true,
  "data": {
    "items": [
      {
        "id": "pst_123",
        "postTypeSlug": "post",
        "title": "Welcome to Mayo",
        "slug": "welcome-to-mayo",
        "status": "published",
        "author": { "id": "usr_7890", "displayName": "Admin" },
        "publishedAt": "2026-11-25T14:00:00.000Z",
        "customFields": {}
      }
    ],
    "pagination": {
      "total": 1,
      "page": 1,
      "limit": 20,
      "totalPages": 1
    }
  }
}
```

### 4.2 Create Post
* **Endpoint**: `POST /api/v1/content/:postType`
* **Auth**: Session with permission `posts:create`
* **Request Body**:
```json
{
  "title": "New Product Announcement",
  "slug": "new-product-announcement",
  "status": "draft",
  "contentBlocks": [
    {
      "type": "heading",
      "attrs": { "level": 2 },
      "content": [{ "type": "text", "text": "Revolutionary Features" }]
    },
    {
      "type": "paragraph",
      "content": [{ "type": "text", "text": "Details about our latest release." }]
    }
  ],
  "customFields": {
    "releaseDate": "2026-12-01",
    "isFeatured": true
  }
}
```
* **Success Response (201 Created)**: Returns created post object.

---

## 5. Media Asset Endpoints (`/api/v1/media`)

### 5.1 Upload Media Asset
* **Endpoint**: `POST /api/v1/media/upload`
* **Auth**: Active session with `media:upload` permission
* **Content-Type**: `multipart/form-data` (Field: `file`)
* **Success Response (201 Created)**:
```json
{
  "success": true,
  "data": {
    "id": "med_4567",
    "fileName": "a3b9-4c2d.webp",
    "originalName": "header-photo.jpg",
    "mimeType": "image/webp",
    "fileSize": 248102,
    "width": 1920,
    "height": 1080,
    "url": "/uploads/2026/11/a3b9-4c2d.webp",
    "variants": {
      "thumbnail": "/uploads/2026/11/a3b9-4c2d-thumb.webp",
      "medium": "/uploads/2026/11/a3b9-4c2d-med.webp",
      "large": "/uploads/2026/11/a3b9-4c2d-large.webp"
    }
  }
}
```

---

## 6. Public Form Submissions (`/api/v1/forms`)

### 6.1 Submit Form
* **Endpoint**: `POST /api/v1/forms/:formId/submit`
* **Auth**: Public (Protected by Honeypot and optional Turnstile/hCaptcha)
* **Request Body**: Dynamic JSON matching form field keys
* **Success Response (200 OK)**:
```json
{
  "success": true,
  "data": {
    "message": "Thank you! Your message has been received."
  }
}
```
