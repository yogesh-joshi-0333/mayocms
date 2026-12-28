> **Historical (archived 2026-12-28).** This file is part of Mayo's original planning notes and is no longer kept up to date, so it may not match the code. Current docs: [AGENTS.md](../../../AGENTS.md), [docs/TASKS.md](../../TASKS.md) and https://mayo.devyogesh.com/docs. Where they disagree, the code wins.

# Module Specification: Schema & Custom Post Types (schema-and-post-types.md)

> **Historical document.** Written before the 2026-12-01 audit; some details describe an older design. The current, verified status of every feature is in [framework-master-plan.md](../implementation/framework-master-plan.md). When they disagree, the master plan wins.

**Project Name**: Mayo  
**Document Version**: 1.0.0  
**Last Updated**: 2026-11-25  

---

## 1. Module Purpose & Responsibilities
The **Schema & Custom Post Types** module acts as the "Advanced Custom Fields (ACF)" and `register_post_type` engine of Mayo. It allows users to visually define arbitrary content types (e.g., `portfolio`, `product`, `event`) and attach structured custom fields (text, number, date, image, select, relationship) with zero database migrations required.

## 2. Functional Requirements
* **FR-CPT-001**: Visual Custom Post Type registration and dynamic menu injection.
* **FR-CPT-002**: Custom field definition, validation, and serialization.

## 3. Technology Dependencies
* Drizzle ORM
* Zod (Dynamic schema compilation and input validation)
* React & Lucide Icons (Visual Schema Builder UI)

## 4. Directory Structure
```
src/
├── server/
│   ├── api/schema.ts               # /api/v1/schema router
│   ├── api/content-dynamic.ts      # Dynamic Express router for /api/v1/content/:postType
│   └── services/schema/
│       ├── schema-service.ts       # CPT registration & field management
│       └── field-validator.ts      # Validates submitted post fields against CPT rules
└── admin/
    └── schema/                     # Visual Schema Builder UI
        ├── PostTypeManager.tsx     # CPT listing and creation modal
        └── CustomFieldBuilder.tsx  # Drag-and-drop custom field editor
```

## 5. Interfaces & Contracts
```typescript
export interface CustomPostType {
  id: string;
  slug: string;
  singularName: string;
  pluralName: string;
  icon: string;
  hasArchive: boolean;
  menuPosition: number;
  supportsEditor: boolean;
  supportsThumbnail: boolean;
  supportsCustomFields: boolean;
}

export interface CustomFieldDefinition {
  id: string;
  postTypeId: string;
  fieldKey: string;
  fieldLabel: string;
  fieldType: 'text' | 'textarea' | 'number' | 'boolean' | 'date' | 'image' | 'select';
  isRequired: boolean;
  optionsJson?: string;
  defaultValue?: string;
  sortOrder: number;
}
```

## 6. Data Ownership & Lifecycle
* **Ownership**: `custom_post_types`, `custom_field_definitions`, and `post_custom_fields` tables.
* **Lifecycle**: Registered CPTs persist indefinitely; deleting a CPT performs a cascading delete on attached field definitions and post entries.

## 7. Testing Requirements & Tasks
* Contract tests registering a new post type and verifying dynamic endpoint generation.
* Unit tests for custom field type validation (e.g., rejecting text in a number field).
* **Related Tasks**: [TASK-301](../implementation/phases.md#task-301), [TASK-302](../implementation/phases.md#task-302), [TASK-303](../implementation/phases.md#task-303).
