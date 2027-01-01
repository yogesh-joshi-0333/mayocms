/** Tools → Import from a file: CSV, JSON, Markdown, RSS/Atom or Ghost into posts, or CSV into a model (tasks 76/77). */
import { useState, type ChangeEvent } from 'react';
import { FileUp, Loader2 } from 'lucide-react';

export interface GenericReportView {
  imported: number;
  drafts?: number;
  skippedDuplicates?: number;
  preview: boolean;
  /** Posts this run did not reach; sending the same files again carries on. */
  remaining?: number;
  unknownColumns?: string[];
  errors: Array<{ item: string; error: string }>;
}

/** The server's limit for one import file (`routes/tools.ts`, `routes/import-generic.ts`). */
const IMPORT_FILE_MAX_MB = 25;

/** Why these files cannot be sent, or null. Said before a long upload that the server would refuse. */
export function importFileProblem(files: ReadonlyArray<{ name: string; size: number }>): string | null {
  const big = files.find((f) => f.size > IMPORT_FILE_MAX_MB * 1024 * 1024);
  return big
    ? `${big.name} is ${Math.ceil(big.size / 1024 / 1024)} MB; one file can be ${IMPORT_FILE_MAX_MB} MB at most. Export the old site in parts (for example by date) and import them one after another: posts already here are skipped.`
    : null;
}

export function describeGenericReport(report: GenericReportView): string {
  const skipped = report.skippedDuplicates ?? 0;
  if (report.preview) {
    return `Dry run: ${report.imported} would be imported${skipped ? `, ${skipped} already here` : ''}. Nothing was written.`;
  }
  const left = report.remaining ? ` ${report.remaining} still to go.` : '';
  const drafts = report.drafts ? ` (${report.drafts} as ${report.drafts === 1 ? 'a draft' : 'drafts'})` : '';
  return `Imported ${report.imported}${drafts}${skipped ? `, skipped ${skipped} already here` : ''}.${left}`;
}

/**
 * Adds the next run of the same files to the total so far. A later run meets the posts of the earlier ones again,
 * so those are not "already here", and its problems list covers the earlier runs too.
 */
export function addImportRun(total: GenericReportView | null, run: GenericReportView): GenericReportView {
  if (!total) return run;
  return {
    ...run,
    imported: total.imported + run.imported,
    drafts: (total.drafts ?? 0) + (run.drafts ?? 0),
    skippedDuplicates: Math.max(0, (run.skippedDuplicates ?? 0) - total.imported),
  };
}

export function GenericImportReportView({ report }: { report: GenericReportView }) {
  return (
    <div className="space-y-2 text-sm">
      <p role="status" className="text-slate-100">{describeGenericReport(report)}</p>
      {report.unknownColumns && report.unknownColumns.length > 0 && (
        <p className="text-amber-300">Columns the model does not have (ignored): {report.unknownColumns.join(', ')}</p>
      )}
      {report.errors.length > 0 && (
        <ul className="space-y-1 text-red-300">
          {report.errors.slice(0, 20).map((e, i) => (
            <li key={i}>{e.item}: {e.error}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function GenericImportCard() {
  const [files, setFiles] = useState<File[]>([]);
  const [model, setModel] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [report, setReport] = useState<GenericReportView | null>(null);

  const run = async (preview: boolean) => {
    if (files.length === 0) return;
    setError(importFileProblem(files));
    setReport(null);
    if (importFileProblem(files)) return;
    setBusy(true);
    try {
      const form = new FormData();
      for (const f of files) form.append('files', f);
      if (preview) form.append('preview', 'true');
      if (model.trim()) form.append('model', model.trim());
      // A large file is written in several requests: the same files are sent again until nothing is left.
      let total: GenericReportView | null = null;
      do {
        const res = await fetch('/api/v1/tools/import-generic', { method: 'POST', body: form });
        const json = (await res.json().catch(() => null)) as
          | { success: boolean; data?: GenericReportView; error?: { message: string } }
          | null;
        if (!res.ok || !json?.success || !json.data) {
          setError(json?.error?.message ?? 'The import could not be done.');
          break;
        }
        total = addImportRun(total, json.data);
        setReport(total);
      } while (total.remaining);
    } catch {
      setError('The import could not be done. Check the connection and retry; importing again is safe, posts already here are skipped.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="rounded-3xl glass p-6 space-y-4">
      <h2 className="text-base font-bold text-slate-100 flex items-center gap-2">
        <FileUp className="w-4 h-4 text-blue-400" /> Import from a file
      </h2>
      <p className="text-sm text-slate-400">
        CSV or a JSON list of posts, Markdown posts, an RSS/Atom feed, a Ghost export, Medium/HTML posts, or a zip of those files (a Medium export zip works as it is).
        Posts already here are skipped, so running it again is safe.
        For CSV into a model instead of posts, name the model below.
      </p>
      <input
        type="file"
        multiple
        accept=".csv,.tsv,.json,.md,.markdown,.xml,.rss,.atom,.html,.htm,.zip"
        aria-label="Import file"
        onChange={(e: ChangeEvent<HTMLInputElement>) => setFiles(Array.from(e.target.files ?? []))}
        className="block w-full text-sm text-slate-200"
      />
      {files.length > 1 && <p className="text-sm text-slate-400">{files.length} files chosen. Each is imported on its own; a bad file is reported and does not stop the rest.</p>}
      <label className="block text-sm text-slate-400">
        Model slug (CSV only, optional)
        <input
          value={model}
          onChange={(e) => setModel(e.target.value)}
          placeholder="e.g. book"
          className="mt-1 block w-full rounded bg-slate-950/70 border border-slate-800 px-3 py-2 text-slate-100"
        />
      </label>
      <div className="flex gap-2">
        <button
          type="button"
          disabled={files.length === 0 || busy}
          onClick={() => void run(true)}
          className="rounded px-4 py-2 text-sm bg-slate-800 text-slate-100 disabled:opacity-50"
        >
          Dry run first
        </button>
        <button
          type="button"
          disabled={files.length === 0 || busy}
          onClick={() => void run(false)}
          className="rounded px-4 py-2 text-sm bg-blue-600 text-white disabled:opacity-50 flex items-center gap-2"
        >
          {busy && <Loader2 className="w-4 h-4 animate-spin" />} Import
        </button>
      </div>
      {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
      {report && <GenericImportReportView report={report} />}
    </div>
  );
}
