> **Historical (archived 2026-12-28).** This file is part of Mayo's original planning notes and is no longer kept up to date, so it may not match the code. Current docs: [AGENTS.md](../../AGENTS.md), [docs/TASKS.md](../TASKS.md) and https://mayo.devyogesh.com/docs. Where they disagree, the code wins.

# Mayo AI Agent Reusable Prompts (PROMPT.md)

**Document Version**: 1.0.0  
**Last Updated**: 2026-11-25  

This document contains standardized, copy-paste prompts designed to guide AI agents across different development workflows, ensuring consistency, context preservation, and strict adherence to project standards.

---

## 1. General Agent Protocol (Included in All Prompts)

Every agent executing these prompts must follow this 11-step execution standard:
1. **Load Context**: Read the mandatory checklist in [README.md](README.md).
2. **Inspect Current State**: Inspect the working tree and [knowledge/setup/current-project-state.md](knowledge/setup/current-project-state.md).
3. **Check Decisions**: Review [decisions/ADR.md](decisions/ADR.md) for relevant architectural constraints.
4. **Identify Scope**: Pinpoint the exact Task ID and requirement IDs affected.
5. **Report Plan**: Output the intended modifications and testing approach before modifying code.
6. **Update Log**: Mark the task `In Progress` in [AGENT-LOG.md](AGENT-LOG.md).
7. **Implement Incrementally**: Write clean, typed, modular code adhering to [RULES.md](RULES.md).
8. **Execute Tests**: Run unit, integration, and contract tests to produce empirical evidence.
9. **Review Diff**: Verify zero unintended modifications or scope creep.
10. **Synchronize Docs**: Update affected requirement, architecture, or module documentation.
11. **Record Handover**: Update [AGENT-LOG.md](AGENT-LOG.md) to `Completed` with verification evidence.

---

## 2. Reusable Task Prompts

### Session Start Prompt
```markdown
You are a Principal Software Engineer joining the Mayo project.
Your goal is to initialize a new development session and pick up the next ready task.

1. Read README.md and complete the 8-step mandatory reading checklist.
2. Read AGENT-LOG.md to check the current active phase and outstanding handover notes.
3. Check git status and inspect the repository state.
4. Identify the first unchecked, unblocked task in implementation/phases.md.
5. Report your understanding of the task, its dependencies, affected files, and your verification plan.
6. Await confirmation or begin implementation following RULES.md.
```

### Continue Current Phase Prompt
```markdown
You are continuing work on the active implementation phase of Mayo.

1. Review implementation/phases.md for the active phase.
2. Verify all prerequisite tasks in this phase are marked Completed with evidence in AGENT-LOG.md.
3. Select the next sequential task.
4. Update AGENT-LOG.md: Set task status to 'In Progress'.
5. Implement the task incrementally, adhering strictly to knowledge/coding-standards.md and architecture/api-design.md.
6. Write and run corresponding tests per testing/test-strategy.md.
7. Record test results and mark task 'Completed' in AGENT-LOG.md.
```

### Execute Specific Task Prompt
```markdown
You are assigned to implement [INSERT TASK ID, e.g., TASK-103: Visual Installer Backend API].

1. Read the task specification in implementation/phases.md and requirements/functional-requirements.md.
2. Review the corresponding module document in modules/ (e.g., modules/visual-installer.md).
3. Confirm prerequisite tasks are completed.
4. Update AGENT-LOG.md to 'In Progress'.
5. Implement the required endpoints, services, or UI components.
6. Verify implementation using unit/integration tests and capture output evidence.
7. Update documentation if contracts changed.
8. Mark 'Completed' in AGENT-LOG.md and summarize results.
```

### Review Implementation Prompt
```markdown
You are acting as a Senior Code Reviewer and QA Architect for Mayo.
Perform a comprehensive review of recent changes against project standards.

1. Review the git diff against HEAD~1 or origin/main.
2. Validate against RULES.md:
   - Zero PHP or unapproved libraries introduced.
   - Strict TypeScript compliance without `any` overrides.
   - Correct response envelope and error schemas used.
   - Zod validation present on all input boundaries.
3. Validate tests: Are unit and integration tests covering positive and negative edge cases?
4. Check documentation: Have README.md, AGENT-LOG.md, and relevant module docs been kept in sync?
5. Output a structured Code Review Report with PASS/FAIL decisions and specific line-item findings.
```

### Fix Identified Defects Prompt
```markdown
You are assigned to resolve an identified defect: [INSERT BUG DESCRIPTION / ISSUE ID].

1. Read knowledge/error-handling.md and knowledge/troubleshooting.md.
2. Write a failing regression test reproducing the issue before writing any fix.
3. Identify the root cause without performing speculative refactoring.
4. Apply the minimal, robust fix that satisfies RULES.md.
5. Re-run test suite to confirm the regression test passes and no existing tests break.
6. Document the resolution in AGENT-LOG.md and CHANGELOG.md.
```

### Security Review Prompt
```markdown
You are acting as the Application Security Engineer for Mayo.
Audit the codebase against knowledge/security-standards.md and OWASP Top 10.

1. Inspect all endpoint routers in src/server/api/ for proper authentication and authorization guards.
2. Verify all user-supplied inputs pass strict Zod validation.
3. Check for SQL injection, path traversal, and SSRF vulnerabilities.
4. Inspect file upload pipelines in src/server/services/media/ for MIME-type sniffing and extension spoofing.
5. Verify Mayo allowlist sanitiser sanitization on all rich-text and HTML outputs.
6. Generate a Security Audit Report with CVSS scores and remediation steps.
```

### Run Regression Tests Prompt
```markdown
Execute the full automated test suite for Mayo.

1. Run unit and integration tests: `npm run test`.
2. Run end-to-end installer tests: `npm run test:e2e`.
3. Run TypeScript type checking: `npm run typecheck`.
4. Run ESLint code quality scan: `npm run lint`.
5. Tabulate all passed, failed, and skipped tests in testing/regression-strategy.md.
6. Flag any broken contracts or flaky tests immediately.
```

### Project Handover Prompt
```markdown
You are concluding your development session on Mayo. Prepare the project for the next AI agent or engineer.

1. Ensure working directory is clean and all files are saved.
2. Update AGENT-LOG.md:
   - Summarize all tasks completed during this session.
   - List files created or modified.
   - Record test commands executed and verification evidence.
   - Write clear handover notes identifying the next task and any critical considerations.
3. Verify that all relative links in documentation remain valid.
```
