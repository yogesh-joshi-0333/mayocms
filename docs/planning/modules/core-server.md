> **Historical (archived 2026-12-28).** This file is part of Mayo's original planning notes and is no longer kept up to date, so it may not match the code. Current docs: [AGENTS.md](../../../AGENTS.md), [docs/TASKS.md](../../TASKS.md) and https://mayo.devyogesh.com/docs. Where they disagree, the code wins.

# Module Specification: Core Server & Runtime (core-server.md)

> **Historical document.** Written before the 2026-12-01 audit; some details describe an older design. The current, verified status of every feature is in [framework-master-plan.md](../implementation/framework-master-plan.md). When they disagree, the master plan wins.

**Project Name**: Mayo  
**Document Version**: 1.0.0  
**Last Updated**: 2026-11-25  

---

## 1. Module Purpose & Responsibilities
The **Core Server** module orchestrates the single-process execution of the Express.js HTTP application, mounts global security and logging middleware, hosts the REST API router (`/api/v1`), serves the Admin SPA at `/admin`, and passes unhandled public routes to the `@astrojs/node` SSR middleware.

## 2. Functional Requirements
* **FR-INST-001**: Intercept all incoming traffic and redirect to `/setup` if `installed.lock` is absent.
* **FR-AUTH-001**: Parse incoming cookies and pass session data down the middleware chain.
* **FR-THEME-001**: Route public page requests into Astro SSR pipeline.

## 3. Technology Dependencies
* Express.js (`4.21+` / `5.x`)
* `@astrojs/node` SSR Adapter
* Helmet & CORS
* Pino HTTP Logger

## 4. Directory Structure
```
src/server/
├── server.ts               # Primary server instantiation & listen logic
├── app.ts                  # Express application configuration & middleware chain
├── middleware/
│   ├── security.ts         # Helmet & rate limiting
│   ├── install-guard.ts    # Redirect to /setup if uninstalled
│   ├── auth.ts             # Session verification & RBAC
│   └── error.ts            # Global canonical error handler
└── routes/
    ├── api.ts              # /api/v1 root router
    └── admin.ts            # /admin static router
```

## 5. Interfaces & Contracts
```typescript
export interface ServerConfig {
  port: number;
  host: string;
  isTestMode?: boolean;
}

export function createApp(config?: Partial<ServerConfig>): Express;
export function startServer(config?: Partial<ServerConfig>): Promise<http.Server>;
```

## 6. Data Ownership & Lifecycle
* **Ownership**: Express process configuration, port bindings, HTTP connection handles.
* **Lifecycle**: Instantiated on `npm start`, graceful shutdown on `SIGTERM` / `SIGINT`.

## 7. Dependencies on Other Modules
* Depends on `VisualInstaller` to query installation status.
* Depends on `AuthAndRBAC` for session validation middleware.
* Depends on `ThemeAndAstroRenderer` to mount the SSR handler.

## 8. Error Handling & Security Considerations
* Catches all unhandled promise rejections and passes them to `errorHandler`.
* Strict CSP headers configured via Helmet to prevent frame hijacking and inline script injections.

## 9. Configuration
* `PORT` (default: `4444`)
* `NODE_ENV` (default: `development`)

## 10. Testing Requirements & Tasks
* Supertest tests asserting port binding and security headers.
* **Related Tasks**: [TASK-101](../implementation/phases.md#task-101).
