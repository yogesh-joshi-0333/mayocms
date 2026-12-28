> **Historical (archived 2026-12-28).** This file is part of Mayo's original planning notes and is no longer kept up to date, so it may not match the code. Current docs: [AGENTS.md](../../../AGENTS.md), [docs/TASKS.md](../../TASKS.md) and https://mayo.devyogesh.com/docs. Where they disagree, the code wins.

# Observability & Monitoring Specification (observability.md)

**Project Name**: Mayo  
**Document Version**: 1.0.0  
**Last Updated**: 2026-11-25  

This document defines structured logging, health check endpoints, diagnostic metrics, and alert criteria for Mayo.

---

## 1. Structured JSON Logging

All logs are emitted as structured JSON to `stdout` using **Pino**:

```json
{
  "level": 30,
  "time": 1732545000000,
  "pid": 12345,
  "hostname": "vps-web-01",
  "correlationId": "req_88f2a1b9",
  "method": "POST",
  "path": "/api/v1/content/post",
  "statusCode": 201,
  "durationMs": 14.2,
  "msg": "Post created successfully"
}
```

* **Log Levels**:
  * `debug`: Granular internal tracing (disabled in production).
  * `info`: Request completion, startup sequences, plugin mount events.
  * `warn`: Rate limit hits, failed login attempts, plugin hook timeouts.
  * `error`: Uncaught exceptions, database lock failures, corrupt image uploads.

---

## 2. Health Check Endpoint (`/api/v1/health`)

* **Endpoint**: `GET /api/v1/health`
* **Response (200 OK)**:
```json
{
  "status": "healthy",
  "uptimeSeconds": 86420,
  "timestamp": "2026-11-25T14:30:00.000Z",
  "checks": {
    "database": { "status": "up", "latencyMs": 0.4 },
    "storage": { "status": "up", "writable": true },
    "memory": { "rssMb": 112, "heapUsedMb": 68 }
  }
}
```
* **Failure Response (503 Service Unavailable)**: Emitted if SQLite connection fails or disk space is exhausted.
