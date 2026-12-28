> **Historical (archived 2026-12-28).** This file is part of Mayo's original planning notes and is no longer kept up to date, so it may not match the code. Current docs: [AGENTS.md](../../../AGENTS.md), [docs/TASKS.md](../../TASKS.md) and https://mayo.devyogesh.com/docs. Where they disagree, the code wins.

# Error Handling Architecture & Standards (error-handling.md)

**Project Name**: Mayo  
**Document Version**: 1.0.0  
**Last Updated**: 2026-11-25  

This document defines error classification, canonical error codes, envelope schemas, HTTP status mappings, and logging standards for Mayo.

---

## 1. Canonical Error Envelope

Every failed API response must return `Content-Type: application/json` matching this structure:

```json
{
  "success": false,
  "error": {
    "code": "STRING_ERROR_CODE",
    "message": "Human-readable description suitable for display.",
    "details": [
      {
        "field": "adminEmail",
        "issue": "Invalid email address format"
      }
    ],
    "timestamp": "2026-11-25T14:30:00.000Z"
  }
}
```

---

## 2. Standard Error Code Registry

| Error Code | HTTP Status | Meaning & Cause | Safe Client Action |
| :--- | :---: | :--- | :--- |
| **`VALIDATION_ERROR`** | 400 | Request body failed Zod schema validation. | Highlight invalid fields in UI. |
| **`AUTH_INVALID_CREDENTIALS`** | 401 | Username or password incorrect. | Prompt user to re-enter credentials. |
| **`AUTH_UNAUTHENTICATED`** | 401 | Session missing, invalid, or expired. | Redirect to `/admin/login`. |
| **`AUTH_FORBIDDEN`** | 403 | User lacks required role/permission. | Display permission denied toast. |
| **`SETUP_LOCKED`** | 403 | Installation wizard accessed after install. | Redirect to public homepage `/`. |
| **`RESOURCE_NOT_FOUND`** | 404 | Post, user, or media asset not found. | Render 404 Not Found screen. |
| **`RESOURCE_CONFLICT`** | 409 | Duplicate slug, username, or email. | Prompt user to change unique field. |
| **`MEDIA_INVALID_FORMAT`** | 422 | Upload failed MIME-type magic verification. | Advise user to upload valid image. |
| **`DATABASE_LOCKED`** | 503 | SQLite busy timeout exceeded under load. | Retry request with exponential backoff. |
| **`INTERNAL_SERVER_ERROR`** | 500 | Unhandled exception in application logic. | Display generic error; check server logs. |

---

## 3. Global Express Error Handler Middleware

```typescript
export function errorHandler(
  err: Error,
  req: Request,
  res: Response,
  next: NextFunction
) {
  const isAppError = err instanceof AppError;
  const statusCode = isAppError ? err.statusCode : 500;
  const errorCode = isAppError ? err.code : 'INTERNAL_SERVER_ERROR';
  const message = isAppError ? err.message : 'An unexpected error occurred.';

  // Log internal details securely with correlation ID
  logger.error({
    correlationId: req.id,
    path: req.path,
    method: req.method,
    errorCode,
    stack: err.stack
  });

  res.status(statusCode).json({
    success: false,
    error: {
      code: errorCode,
      message,
      details: isAppError ? err.details : [],
      timestamp: new Date().toISOString()
    }
  });
}
```
