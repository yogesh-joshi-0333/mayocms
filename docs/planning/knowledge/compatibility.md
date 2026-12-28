> **Historical (archived 2026-12-28).** This file is part of Mayo's original planning notes and is no longer kept up to date, so it may not match the code. Current docs: [AGENTS.md](../../../AGENTS.md), [docs/TASKS.md](../../TASKS.md) and https://mayo.devyogesh.com/docs. Where they disagree, the code wins.

# Compatibility & Platform Support Matrix (compatibility.md)

**Project Name**: Mayo  
**Document Version**: 1.0.0  
**Last Updated**: 2026-11-25  

This document details supported runtimes, operating systems, browsers, and external tool integrations.

---

## 1. Server Runtime Support

| Runtime | Version Supported | Status | Notes |
| :--- | :---: | :---: | :--- |
| **Node.js** | `>= 20.18.0 LTS` | **Primary** | Recommended production runtime |
| **Node.js** | `22.x LTS` | Supported | Validated under active testing |
| **Node.js** | `< 20.0.0` | **Unsupported** | Lacks required ESM & crypto primitives |
| **Bun** | `1.1+` | Experimental | Supported for dev, but Node LTS recommended for production |
| **Deno** | - | Unsupported | Not supported in current architecture |

---

## 2. Operating Systems & Container Runtimes

* **Ubuntu / Debian**: 20.04, 22.04, 24.04 LTS (Fully tested & recommended).
* **Alpine Linux**: 3.19+ (Recommended for minimal Docker containers).
* **macOS**: Sonoma 14+, Sequoia 15+ (Local development supported).
* **Windows Server**: 2022+ / Windows 11 via WSL2 or native Node.

---

## 3. Client Browser Support (Admin Dashboard & Public Site)

* **Google Chrome / Chromium**: Latest 2 major versions.
* **Mozilla Firefox**: Latest 2 major versions.
* **Apple Safari**: 16.4+ (Desktop & Mobile).
* **Microsoft Edge**: Latest 2 major versions.
* **Legacy Browsers (IE11)**: Completely unsupported.
