# Production Deployment Guide (deployment-guide.md)

**Project Name**: Mayo  
**Document Version**: 1.0.0  
**Last Updated**: 2026-11-25  

This guide provides operational step-by-step instructions for deploying and running Mayo in production environments.

---

## 1. System Requirements

* **Operating System**: Ubuntu 22.04 LTS / 24.04 LTS or Debian 12
* **Hardware**: Minimum 1 vCPU, 1 GB RAM, 10 GB SSD storage
* **Software**: Node.js `>= 20.18.0 LTS`, PM2 or systemd, Nginx or Caddy

---

## 2. Production Deployment Steps (Ubuntu + PM2)

### Step 1: Install Node.js LTS
```bash
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt-get install -y nodejs
```

### Step 2: Clone and Build
```bash
cd the repository root
npm ci
npm run build
```

### Step 3: Configure PM2 Process Manager
Create `ecosystem.config.cjs`:
```javascript
module.exports = {
  apps: [{
    name: 'mayo',
    script: 'dist/server/server.js',
    instances: 1,
    exec_mode: 'fork',
    env: {
      NODE_ENV: 'production',
      PORT: 3000
    }
  }]
};
```

Start the application:
```bash
pm2 start ecosystem.config.cjs
pm2 save
pm2 startup
```

### Step 4: Configure Nginx & SSL
Install Certbot for automated SSL:
```bash
sudo apt install -y nginx certbot python3-certbot-nginx
sudo certbot --nginx -d yourdomain.com
```

Link the Nginx site configuration documented in [architecture/deployment-architecture.md](file://docs/planning/architecture/deployment-architecture.md).
