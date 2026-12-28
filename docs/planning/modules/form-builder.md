> **Historical (archived 2026-12-28).** This file is part of Mayo's original planning notes and is no longer kept up to date, so it may not match the code. Current docs: [AGENTS.md](../../../AGENTS.md), [docs/TASKS.md](../../TASKS.md) and https://mayo.devyogesh.com/docs. Where they disagree, the code wins.

# Module Specification: Visual Form Builder (form-builder.md)

> **Historical document.** Written before the 2026-12-01 audit; some details describe an older design. The current, verified status of every feature is in [framework-master-plan.md](../implementation/framework-master-plan.md). When they disagree, the master plan wins.

**Project Name**: Mayo  
**Document Version**: 1.0.0  
**Last Updated**: 2026-11-25  

---

## 1. Module Purpose & Responsibilities
The **Form Builder** is an official bundled plugin that replicates the capabilities of Gravity Forms / WPForms. It allows administrators to visually construct custom forms (contact, surveys, event signups), embed forms as interactive blocks within posts or pages, validate submissions server-side, store records in the database, and trigger automated transactional email notifications.

## 2. Functional Requirements
* **FR-FORM-001**: Visual form creation, field validation, submission storage, and email notifications.
* Honeypot anti-spam protection to prevent bot submissions without annoying user captchas.

## 3. Technology Dependencies
* Plugin Engine (`PluginEngine`)
* React (Admin Form Constructor UI)
* Astro Islands / Preact (Public interactive `<FormBlock.astro />` component)
* Nodemailer / Transactional Email Service

## 4. Directory Structure
```
plugins/form-builder/
├── plugin.json                     # Plugin metadata
├── index.ts                        # Backend registration entry point
├── schema.ts                       # Drizzle schema for forms & submissions
├── api/
│   ├── admin-forms.ts              # /api/v1/plugins/forms (Admin CRUD)
│   └── submit.ts                   # /api/v1/forms/:formId/submit (Public API)
├── admin/
│   ├── FormBuilderView.tsx         # Drag-and-drop form canvas
│   └── SubmissionsTable.tsx        # View and export collected responses
└── components/
    └── FormBlock.astro             # Public Astro form island
```

## 5. Schema Definitions
```sql
CREATE TABLE forms (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    description TEXT,
    fields_json TEXT NOT NULL,         -- JSON array of fields (type, label, required, placeholder)
    notification_email TEXT,
    success_message TEXT NOT NULL DEFAULT 'Thank you! Your submission has been received.',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE form_submissions (
    id TEXT PRIMARY KEY,
    form_id TEXT NOT NULL REFERENCES forms(id) ON DELETE CASCADE,
    data_json TEXT NOT NULL,           -- Submitted key-value pairs
    ip_address TEXT,
    user_agent TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX idx_submissions_form ON form_submissions(form_id);
```

## 6. Public Astro Island Component (`FormBlock.astro`)
```astro
---
// Rendered server-side with client island for submission
interface Props {
  formId: string;
}
const { formId } = Astro.props;
const form = await formService.getFormById(formId);
---

<div class="form-wrapper bg-white shadow rounded-lg p-6 my-6">
  <h3 class="text-xl font-bold mb-2">{form.title}</h3>
  {form.description && <p class="text-gray-600 mb-4">{form.description}</p>}
  
  <form action={`/api/v1/forms/${formId}/submit`} method="POST" class="space-y-4">
    <!-- Honeypot anti-spam field (hidden from real users) -->
    <input type="text" name="_hp_company" style="display:none" tabindex="-1" autocomplete="off" />

    {form.fields.map((field) => (
      <div>
        <label class="block text-sm font-medium text-gray-700">{field.label}</label>
        <input 
          type={field.type} 
          name={field.name} 
          required={field.isRequired}
          placeholder={field.placeholder}
          class="mt-1 block w-full rounded border-gray-300 shadow-sm"
        />
      </div>
    ))}

    <button type="submit" class="btn btn-primary px-4 py-2 bg-blue-600 text-white rounded">
      Submit
    </button>
  </form>
</div>
```

## 7. Testing Requirements & Tasks
* Contract test submitting valid form data and asserting database insertion.
* Security test: Verify submissions with populated honeypot fields are silently rejected without saving.
* **Related Tasks**: [TASK-603](../implementation/phases.md#task-603), [TASK-604](../implementation/phases.md#task-604), [TASK-605](../implementation/phases.md#task-605).
