> **Historical (archived 2026-12-28).** This file is part of Mayo's original planning notes and is no longer kept up to date, so it may not match the code. Current docs: [AGENTS.md](../../../AGENTS.md), [docs/TASKS.md](../../TASKS.md) and https://mayo.devyogesh.com/docs. Where they disagree, the code wins.

# Data Flow & Sequence Specifications (data-flow.md)

**Project Name**: Mayo  
**Document Version**: 1.0.0  
**Last Updated**: 2026-11-25  

This document details the exact sequence of data flow, actors, error handling paths, and connection lifecycles across core platform operations using ASCII sequence diagrams.

---

## 1. Sequence 1: Visual Setup Wizard Execution

```
[ User Browser ]       [ Setup Router ]       [ Drizzle / SQLite ]       [ File System ]
       |                      |                        |                        |
       | 1. POST /api/v1/setup/install                 |                        |
       |    (Title, Admin, DB)|                        |                        |
       |--------------------->|                        |                        |
       |                      | 2. Check installed.lock|                        |
       |                      |------------------------------------------------>|
       |                      |    Lock NOT found      |                        |
       |                      |<------------------------------------------------|
       |                      |                        |                        |
       |                      | 3. Run Migrations      |                        |
       |                      |----------------------->|                        |
       |                      |    Tables Created      |                        |
       |                      |<-----------------------|                        |
       |                      |                        |                        |
       |                      | 4. Hash Admin Password (Argon2id)               |
       |                      |    Insert Super Admin  |                        |
       |                      |----------------------->|                        |
       |                      |                        |                        |
       |                      | 5. Seed Starter Content (Home, About, Post)     |
       |                      |----------------------->|                        |
       |                      |                        |                        |
       |                      | 6. Write installed.lock                         |
       |                      |------------------------------------------------>|
       |                      |    File Written OK     |                        |
       |                      |<------------------------------------------------|
       |                      |                        |                        |
       | 7. HTTP 200 OK       |                        |                        |
       |    { success: true } |                        |                        |
       |<---------------------|                        |                        |
       |                      |                        |                        |
       | 8. Redirect to /admin/login                   |                        |
       |--------------------->|                        |                        |
```

---

## 2. Sequence 2: Admin Authentication & Session Lifecycle

```
[ Client Browser ]     [ Express Auth Controller ]   [ Argon2 ]    [ SQLite (sessions) ]
        |                          |                     |                   |
        | 1. POST /api/v1/auth/login                     |                   |
        |    { email, password }   |                     |                   |
        |------------------------->|                     |                   |
        |                          | 2. Fetch user by email                  |
        |                          |---------------------------------------->|
        |                          |    Returns user record with pass_hash   |
        |                          |<----------------------------------------|
        |                          |                     |                   |
        |                          | 3. verify(pass_hash, password)          |
        |                          |-------------------->|                   |
        |                          |    Returns TRUE     |                   |
        |                          |<--------------------|                   |
        |                          |                                         |
        |                          | 4. Generate Session UUID & Expires (7d) |
        |                          |    Insert session record                |
        |                          |---------------------------------------->|
        |                          |                                         |
        | 5. HTTP 200 OK           |                                         |
        |    Set-Cookie: mayo_session=UUID; HttpOnly; SameSite=Lax     |
        |    { success: true, user: {...} }                                  |
        |<-------------------------|                                         |
```

---

## 3. Sequence 3: Post Creation, Block Validation & Publishing

```
[ Content Editor ]     [ Post Controller ]    [ Zod / Mayo allowlist sanitiser ]    [ Plugin Bus ]    [ SQLite ]
        |                       |                      |                   |               |
        | 1. POST /api/v1/posts |                      |                   |               |
        |    (Title, Blocks)    |                      |                   |               |
        |---------------------->|                      |                   |               |
        |                       | 2. Validate Block Tree                   |               |
        |                       |--------------------->|                   |               |
        |                       |    Sanitized HTML/JSON                   |               |
        |                       |<---------------------|                   |               |
        |                       |                                          |               |
        |                       | 3. Execute Hook: "beforePostSave"        |               |
        |                       |----------------------------------------->|               |
        |                       |    (Plugins mutate/audit content)        |               |
        |                       |<-----------------------------------------|               |
        |                       |                                                          |
        |                       | 4. Insert Post (status: 'published')                     |
        |                       |    Insert Block Tree JSON                                |
        |                       |    Insert Post Revision Snapshot                         |
        |                       |--------------------------------------------------------->|
        |                       |                                                          |
        |                       | 5. Execute Hook: "afterPostPublish"                      |
        |                       |----------------------------------------->|               |
        |                       |    (Background tasks, webhook dispatch)  |               |
        |                       |<-----------------------------------------|               |
        |                       |                                                          |
        | 6. HTTP 201 Created   |                                                          |
        |    { post: {...} }    |                                                          |
        |<----------------------|                                                          |
```

---

## 4. Sequence 4: Public Page SSR Rendering Lifecycle

```
[ Site Visitor ]     [ Express Server ]     [ Astro SSR Handler ]     [ Content Service ]     [ SQLite ]
       |                     |                       |                         |                  |
       | 1. GET /post/my-post|                       |                         |                  |
       |-------------------->|                       |                         |                  |
       |                     | 2. Route unmatched by Express API               |                  |
       |                     |    Yield to Astro SSR |                         |                  |
       |                     |---------------------->|                         |                  |
       |                     |                       | 3. Execute Frontmatter  |                  |
       |                     |                       |    getBySlug('my-post') |                  |
       |                     |                       |------------------------>|                  |
       |                     |                       |                         | 4. Query DB      |
       |                     |                       |                         |----------------->|
       |                     |                       |                         |    Post & Blocks |
       |                     |                       |                         |<-----------------|
       |                     |                       | 5. Map Blocks to Astro Components          |
       |                     |                       |    <HeroBlock />, <TextBlock />            |
       |                     |                       |    Compile Pure HTML & CSS                 |
       |                     |                       |                         |                  |
       | 6. HTTP 200 OK      |                       |                         |                  |
       |    Content-Type: text/html                  |                         |                  |
       |    (Zero Client JS) |                       |                         |                  |
       |<--------------------------------------------|                         |                  |
```
