> **Historical (archived 2026-12-28).** This file is part of Mayo's original planning notes and is no longer kept up to date, so it may not match the code. Current docs: [AGENTS.md](../../../AGENTS.md), [docs/TASKS.md](../../TASKS.md) and https://mayo.devyogesh.com/docs. Where they disagree, the code wins.

# Module Specification: Media Library & Processing Pipeline (media-library.md)

> **Historical document.** Written before the 2026-12-01 audit; some details describe an older design. The current, verified status of every feature is in [framework-master-plan.md](../implementation/framework-master-plan.md). When they disagree, the master plan wins.

**Project Name**: Mayo  
**Document Version**: 1.0.0  
**Last Updated**: 2026-11-25  

---

## 1. Module Purpose & Responsibilities
The **Media Library** manages file uploads, validates MIME-types via byte sniffing, secures storage paths, and leverages **Sharp** to automatically compress and generate responsive WebP variants for public image delivery.

## 2. Functional Requirements
* **FR-MEDIA-001**: Multipart drag-and-drop file upload with magic-number validation.
* **FR-MEDIA-002**: Automated generation of responsive WebP variants (`thumbnail` 300px, `medium` 800px, `large` 1400px, main 1920px max) while keeping the `original` upload.

## 3. Technology Dependencies
* `multer` (Streaming multipart form data parser)
* `sharp` (High-performance image manipulation worker)
* `file-type` (Binary magic-number inspection)
* `uuid` (Randomized asset filename generation)

## 4. Directory Structure
```
src/
├── server/
│   ├── api/media.ts                # /api/v1/media REST endpoints
│   └── services/media/
│       ├── media-service.ts        # Database record handling & asset deletion
│       ├── image-processor.ts      # Sharp WebP resizing worker
│       └── storage/
│           ├── local-storage.ts    # File system storage provider (uploads/YYYY/MM/)
│           └── s3-storage.ts       # Cloudflare R2 / S3 storage provider
└── admin/
    └── media/                      # Media Gallery React UI
        ├── MediaManager.tsx        # Standalone media library view
        ├── MediaModalPicker.tsx    # Modal asset selector for TipTap editor
        └── UploadDropzone.tsx      # Drag-and-drop upload component
```

## 5. Media Asset Data Structure
```typescript
export interface MediaAsset {
  id: string;
  fileName: string;
  originalName: string;
  mimeType: string;
  fileSize: number;
  width?: number;
  height?: number;
  altText?: string;
  url: string;
  variants: {
    thumbnail: string;  // 150x150 crop
    medium: string;     // 600px width
    large: string;      // 1200px width
  };
  uploadedBy: string;
  createdAt: string;
}
```

## 6. Security & Storage Rules
* Renaming all uploads to UUIDs prevents arbitrary script execution or collision attacks.
* Reject files over 15 MB in size.
* Serve static assets with `X-Content-Type-Options: nosniff`.

## 7. Testing Requirements & Tasks
* Unit test: Upload a malicious executable disguised as `.jpg` and verify rejection.
* Unit test: Upload a valid PNG and assert generated WebP file existence and dimensions.
* **Related Tasks**: [TASK-403](../implementation/phases.md#task-403), [TASK-404](../implementation/phases.md#task-404), [TASK-405](../implementation/phases.md#task-405).
