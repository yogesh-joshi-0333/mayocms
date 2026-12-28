> **Historical (archived 2026-12-28).** This file is part of Mayo's original planning notes and is no longer kept up to date, so it may not match the code. Current docs: [AGENTS.md](../../../AGENTS.md), [docs/TASKS.md](../../TASKS.md) and https://mayo.devyogesh.com/docs. Where they disagree, the code wins.

# Integration Design Specification (integration-design.md)

**Project Name**: Mayo  
**Document Version**: 1.0.0  
**Last Updated**: 2026-11-25  

This document details all external service integrations, contracts, failover behaviors, and storage adapters supported by Mayo.

---

## 1. External Integration Topology

```
+===================================================================================+
|                               mayo Platform                                |
|                                                                                   |
|  +--------------------+  +--------------------+  +-----------------------------+  |
|  |   Email Service    |  |  Storage Adapter   |  |     Payment Gateway         |  |
|  |  (Nodemailer/API)  |  |   (S3 / R2 / Disk) |  |   (Stripe - Phase 6 Plugin) |  |
|  +---------+----------+  +---------+----------+  +--------------+--------------+  |
+============|=======================|============================|=================+
             |                       |                            |
             v                       v                            v
   +--------------------+  +--------------------+       +--------------------+
   | Transactional Email|  | S3-Compatible Cloud|       |    Stripe API      |
   | * SMTP Server      |  | * Cloudflare R2    |       | * Payment Intents  |
   | * Resend API       |  | * AWS S3           |       | * Webhooks Engine  |
   | * SendGrid API     |  | * MinIO / Local    |       |                    |
   +--------------------+  +--------------------+       +--------------------+
```

---

## 2. Transactional Email Integration

### 2.1 Supported Providers
1. **Direct SMTP**: Configured via host, port, user, pass, and TLS flags. Default option for self-hosted mail servers.
2. **Resend API**: Lightweight modern REST email service configured via `RESEND_API_KEY`.
3. **SendGrid API**: Configured via `SENDGRID_API_KEY`.

### 2.2 Retry & Failure Policy
* **Timeout**: Outbound email dispatch requests enforce a strict 5,000ms socket timeout.
* **Retries**: 3 automatic retries with exponential backoff (`500ms`, `1500ms`, `4500ms`).
* **Non-Blocking Operation**: Email dispatch operations (such as form submission alerts or password reset emails) are dispatched asynchronously to prevent blocking the HTTP response cycle.

---

## 3. Object Storage Adapters

### 3.1 Local Disk Storage Adapter (Default)
* **Path**: `./uploads/`
* **Subdirectory Sharding**: Files are organized into `uploads/YYYY/MM/` based on upload timestamp.
* **Serving**: Express static middleware serves files directly with immutable cache-control headers (`max-age=31536000, immutable`).

### 3.2 S3-Compatible Cloud Storage Adapter (Optional)
* Supports AWS S3, Cloudflare R2, DigitalOcean Spaces, and MinIO.
* Implemented via `@aws-sdk/client-s3`.
* Direct pre-signed URL uploads for large assets, reducing server memory footprint.

---

## 4. Webhooks & Automation Integration

* **Outbound Webhooks**: The system dispatches JSON webhooks upon content events (`post.published`, `post.deleted`, `form.submitted`).
* **Payload Verification**: Webhooks include an `X-Mayo-Signature` header computed via HMAC-SHA256 using the site's webhook secret key.
* **Delivery Guarantees**: At-least-once delivery with automatic retry for HTTP status `>= 500` or connection timeouts.
