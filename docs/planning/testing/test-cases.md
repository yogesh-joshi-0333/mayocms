> **Historical (archived 2026-12-28).** This file is part of Mayo's original planning notes and is no longer kept up to date, so it may not match the code. Current docs: [AGENTS.md](../../../AGENTS.md), [docs/TASKS.md](../../TASKS.md) and https://mayo.devyogesh.com/docs. Where they disagree, the code wins.

# Master Test Cases Specification (test-cases.md)

**Project Name**: Mayo  
**Document Version**: 1.0.0  
**Last Updated**: 2026-11-25  

This document catalogs test cases mapped directly to functional requirements in [requirements/functional-requirements.md](../requirements/functional-requirements.md).

---

## 1. Setup & Installation (FR-INST)

| Test ID | Requirement ID | Test Title | Preconditions | Input Data | Expected Outcome |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **TC-INST-001** | FR-INST-001 | Automatic Setup Redirection | `installed.lock` missing | `GET /` | Returns `302 Found` with `Location: /setup` |
| **TC-INST-002** | FR-INST-001 | Setup Health Check | `installed.lock` missing | `GET /api/v1/setup/health` | Returns `200 OK`, `isInstalled: false`, `isNodeSupported: true` |
| **TC-INST-003** | FR-INST-002 | Complete Setup Flow | Fresh environment | Valid site title, admin user, pass | Returns `200 OK`, creates `installed.lock`, seeds DB |
| **TC-INST-004** | FR-INST-003 | Lockout After Install | `installed.lock` present | `GET /setup` | Returns `403 Forbidden` or redirects to `/` |

---

## 2. Authentication & RBAC (FR-AUTH)

| Test ID | Requirement ID | Test Title | Preconditions | Input Data | Expected Outcome |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **TC-AUTH-001** | FR-AUTH-001 | Valid Admin Login | User exists in DB | Valid email & password | Returns `200 OK`, sets `HttpOnly` cookie |
| **TC-AUTH-002** | FR-AUTH-001 | Invalid Password Login | User exists in DB | Incorrect password | Returns `401 Unauthorized` with `AUTH_INVALID_CREDENTIALS` |
| **TC-AUTH-003** | FR-AUTH-002 | Author Deleting User | Author session active | `DELETE /api/v1/users/usr_1` | Returns `403 Forbidden` with `AUTH_FORBIDDEN` |
| **TC-AUTH-004** | FR-AUTH-001 | User Logout | Active session cookie | `POST /api/v1/auth/logout` | Returns `200 OK`, clears cookie, invalidates DB session |

---

## 3. Schema & Content Management (FR-CPT & FR-EDIT)

| Test ID | Requirement ID | Test Title | Preconditions | Input Data | Expected Outcome |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **TC-CPT-001** | FR-CPT-001 | Register New Post Type | Super Admin session | Slug: `portfolio`, Name: `Portfolio` | Returns `201 Created`, creates record in `custom_post_types` |
| **TC-EDIT-001** | FR-EDIT-001 | Create Draft Post | Editor session | Title, TipTap Block Tree JSON | Returns `201 Created`, status `draft` in database |
| **TC-EDIT-002** | FR-EDIT-002 | Publish Post & Rollback | Existing draft post | Click publish, then revert | Snapshot saved in `post_revisions`, rollback restores content |

---

## 4. Media & Forms (FR-MEDIA & FR-FORM)

| Test ID | Requirement ID | Test Title | Preconditions | Input Data | Expected Outcome |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **TC-MED-001** | FR-MEDIA-001 | Reject Executable File | Active author session | Upload `.exe` file renamed `.jpg` | Rejected with `422 MEDIA_INVALID_FORMAT` |
| **TC-MED-002** | FR-MEDIA-002 | Generate WebP Variants | Active author session | Upload 3MB PNG image | Returns `201 Created`, generates `thumb`, `med`, `large` WebP |
| **TC-FORM-001** | FR-FORM-001 | Submit Public Form | Form exists in DB | Valid form fields, empty honeypot | Returns `200 OK`, inserts into `form_submissions` |
| **TC-FORM-002** | FR-FORM-001 | Block Spam Bot Submission | Form exists in DB | Populated honeypot field | Silent rejection, zero database records created |
