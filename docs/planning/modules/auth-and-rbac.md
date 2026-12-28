> **Historical (archived 2026-12-28).** This file is part of Mayo's original planning notes and is no longer kept up to date, so it may not match the code. Current docs: [AGENTS.md](../../../AGENTS.md), [docs/TASKS.md](../../TASKS.md) and https://mayo.devyogesh.com/docs. Where they disagree, the code wins.

# Module Specification: Authentication & RBAC (auth-and-rbac.md)

> **Historical document.** Written before the 2026-12-01 audit; some details describe an older design. The current, verified status of every feature is in [framework-master-plan.md](../implementation/framework-master-plan.md). When they disagree, the master plan wins.

**Project Name**: Mayo  
**Document Version**: 1.0.0  
**Last Updated**: 2026-11-25  

---

## 1. Module Purpose & Responsibilities
The **Auth & RBAC** module handles user authentication, cryptographic password hashing via Argon2id, session lifecycle management, secure HTTP-only cookies, and granular Role-Based Access Control (RBAC) across all protected administrative routes and API endpoints.

## 2. Functional Requirements
* **FR-AUTH-001**: Session-based authentication with `HttpOnly` and `SameSite=Lax` cookies.
* **FR-AUTH-002**: Role-Based Access Control enforcing permissions across 5 standard roles.

## 3. Technology Dependencies
* `argon2` (Argon2id password hashing)
* `crypto` (UUID generation and cryptographically secure random session tokens)
* `cookie-parser` (Express cookie extraction)
* Zod (Login & user input validation)

## 4. Directory Structure
```
src/server/
├── api/auth.ts                     # /api/v1/auth router (login, logout, me)
├── middleware/auth.ts              # requireAuth and requirePermission guards
└── services/auth/
    ├── auth-service.ts             # Credential verification & session generation
    ├── password.ts                 # Argon2id hashing & verification
    ├── session-store.ts            # Drizzle database session CRUD operations
    └── rbac-evaluator.ts           # Role and permission resolution engine
```

## 5. Interfaces & Contracts
```typescript
export interface UserSession {
  sessionId: string;
  userId: string;
  username: string;
  email: string;
  roleId: string;
  permissions: string[];
  expiresAt: Date;
}

export function requirePermission(permission: string): RequestHandler;
```

## 6. Data Ownership & Lifecycle
* **Ownership**: `users`, `sessions`, `roles`, `permissions`, and `role_permissions` tables.
* **Lifecycle**: Sessions persist for 7 days by default; revoked immediately upon logout. Expired sessions are cleaned up weekly.

## 7. Security Considerations
* Protection against timing attacks via constant-time password hash comparison.
* Rate limiting on `/api/v1/auth/login`: 5 attempts per IP per 15 minutes.
* Sessions are tied to user agent and IP hash for anomaly detection.

## 8. Testing Requirements & Tasks
* Unit tests for Argon2id hashing and verification.
* Integration tests for session generation, cookie assignment, and RBAC denial (`403 Forbidden`).
* **Related Tasks**: [TASK-201](../implementation/phases.md#task-201), [TASK-202](../implementation/phases.md#task-202).
