> **Historical (archived 2026-12-28).** This file is part of Mayo's original planning notes and is no longer kept up to date, so it may not match the code. Current docs: [AGENTS.md](../../../AGENTS.md), [docs/TASKS.md](../../TASKS.md) and https://mayo.devyogesh.com/docs. Where they disagree, the code wins.

# Deployment Architecture (deployment-architecture.md)

**Project Name**: Mayo  
**Document Version**: 1.0.0  
**Last Updated**: 2026-11-25  

This document describes the runtime topology, process models, reverse proxy configurations, and containerization strategies for deploying Mayo in production.

---

## 1. Production Deployment Topology

Mayo is designed to be hosted on any standard Virtual Private Server (VPS) or cloud VM running Linux (Ubuntu 22.04/24.04 LTS recommended):

```
+===================================================================================+
|                                    INTERNET                                       |
+===================================================================================+
                                         |
                                         | HTTPS (Port 443)
                                         v
+===================================================================================+
|                        EDGE / REVERSE PROXY (Nginx / Caddy)                       |
|                                                                                   |
|  * TLS Termination (Let's Encrypt automated certificates)                         |
|  * Static Asset Caching for `/uploads/*` and `/_astro/*`                          |
|  * Gzip & Brotli Compression                                                      |
|  * Max Body Size Limit: 15MB                                                      |
+===================================================================================+
                                         |
                                         | HTTP Proxy (http://127.0.0.1:4444)
                                         v
+===================================================================================+
|                     SYSTEMD / PM2 MANAGED APPLICATION PROCESS                     |
|                                                                                   |
|  +-----------------------------------------------------------------------------+  |
|  |             Single Node.js Process (PORT=4444, NODE_ENV=production)         |  |
|  |                                                                             |  |
|  |   * Express HTTP Listener                                                   |  |
|  |   * Embedded Astro SSR Middleware                                           |  |
|  |   * Better-SQLite3 Database Engine (WAL Mode)                               |  |
|  +-----------------------------------------------------------------------------+  |
+===================================================================================+
                                         |
                                         v
+===================================================================================+
|                              PERSISTENT DISK STORAGE                              |
|                                                                                   |
|  * ./data/mayo.db                                        |
|  * ./uploads/                                                   |
+===================================================================================+
```

---

## 2. Nginx Reverse Proxy Configuration Example

```nginx
server {
    listen 80;
    server_name example.com www.example.com;
    return 301 https://$host$request_uri;
}

server {
    listen 443 ssl http2;
    server_name example.com www.example.com;

    ssl_certificate /etc/letsencrypt/live/example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/example.com/privkey.pem;

    client_max_body_size 15M;

    # Static uploads served directly by Nginx for maximum throughput
    location /uploads/ {
        alias ./uploads/;
        expires 30d;
        add_header Cache-Control "public, no-transform";
    }

    # Pass all dynamic and Astro routes to Express
    location / {
        proxy_pass http://127.0.0.1:4444;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection 'upgrade';
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_cache_bypass $http_upgrade;
    }
}
```

---

## 3. Containerized Docker Deployment

For teams utilizing Docker or container orchestration, the multi-stage `Dockerfile` packages the application into an optimized, minimal image:

```dockerfile
# Multi-stage production build
FROM node:20-alpine AS builder
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM node:20-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=4444
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/package*.json ./
COPY --from=builder /app/node_modules ./node_modules

# Ensure data and uploads volume mount points exist
RUN mkdir -p /app/data /app/uploads
VOLUME ["/app/data", "/app/uploads"]

EXPOSE 4444
CMD ["node", "dist/server.js"]
```

---

## 4. High-Availability & Multi-Instance Note

Because default SQLite is embedded and file-based:
* A single standard instance handles thousands of daily visitors with ease.
* For multi-instance load-balanced setups: Configure Drizzle to point to external **PostgreSQL** or **MySQL** via `DATABASE_URL`, and configure the S3 adapter for shared media storage.
