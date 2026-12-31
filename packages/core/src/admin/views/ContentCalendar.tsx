/**
 * @module admin/views/ContentCalendar.tsx
 * @description Editorial calendar (task 70): scheduled items on a month
 * grid, grouped by the site's time zone day (Settings), not UTC or the
 * browser's zone. Clicking an item opens it in the editor.
 */
import { useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { formatSiteDate } from '../../shared/site-date';

export interface CalendarItem { id: string; title: string; status: string; publishedAt?: string | null; /** Assignment due date entry (task 70), shown amber with the assignee. */ kind?: 'scheduled' | 'due'; assigneeName?: string; dueAt?: string | null }
export interface CalendarDay { date: string; inMonth: boolean; items: CalendarItem[] }

const pad = (n: number) => String(n).padStart(2, '0');

/** The 42 cells (6 Sunday-start weeks) of a month, items grouped by site-zone day. */
export function calendarDays(year: number, month: number, items: CalendarItem[], timezone?: string | null): CalendarDay[] {
  const first = new Date(Date.UTC(year, month, 1));
  const start = new Date(Date.UTC(year, month, 1 - first.getUTCDay()));
  const byDate = new Map<string, CalendarItem[]>();
  for (const item of items) {
    const when = item.dueAt ?? item.publishedAt;
    if (!when) continue;
    const date = formatSiteDate(when, { timezone, dateFormat: 'YYYY-MM-DD' });
    if (!date) continue;
    byDate.set(date, [...(byDate.get(date) ?? []), item]);
  }
  return Array.from({ length: 42 }, (_, i) => {
    const d = new Date(start.getTime() + i * 86_400_000);
    const date = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
    return { date, inMonth: d.getUTCMonth() === month, items: byDate.get(date) ?? [] };
  });
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export function ContentCalendar({ items, timezone, initialMonth, onEditItem }: {
  items: CalendarItem[];
  timezone?: string | null;
  /** `YYYY-MM` to open on; defaults to the current site-zone month. */
  initialMonth?: string;
  onEditItem: (id: string) => void;
}) {
  const [monthKey, setMonthKey] = useState(() => initialMonth ?? formatSiteDate(new Date(), { timezone, dateFormat: 'YYYY-MM' }));
  const [year, month] = monthKey.split('-').map(Number) as [number, number];
  const days = useMemo(() => calendarDays(year, month - 1, items, timezone), [year, month, items, timezone]);
  const move = (delta: number) => {
    const d = new Date(Date.UTC(year, month - 1 + delta, 1));
    setMonthKey(`${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}`);
  };
  const nav = 'inline-flex items-center gap-1 px-3 py-1.5 rounded border border-slate-800 bg-slate-900 text-slate-200 hover:bg-slate-800 text-sm';

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-base font-semibold text-slate-100">{MONTHS[month - 1]} {year}</h2>
        <div className="flex gap-2">
          <button type="button" className={nav} onClick={() => move(-1)} aria-label="Previous month">
            <ChevronLeft className="w-4 h-4" aria-hidden="true" /> Previous month
          </button>
          <button type="button" className={nav} onClick={() => move(1)} aria-label="Next month">
            Next month <ChevronRight className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
      </div>
      <p className="text-xs text-slate-400">
        Scheduled items and assignment due dates, by day in the site time zone{timezone ? ` (${timezone})` : ''}. Click one to open it.
      </p>
      <div className="grid grid-cols-7 gap-1 text-center text-[11px] font-medium text-slate-400" aria-hidden="true">
        {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d) => <div key={d} className="py-1">{d}</div>)}
      </div>
      <div className="grid grid-cols-7 gap-1">
        {days.map((day) => (
          <div key={day.date} className={`min-h-20 rounded border p-1.5 ${day.inMonth ? 'border-slate-800 bg-slate-950/60' : 'border-slate-900 bg-slate-950/20 opacity-50'}`}>
            <p className="text-[11px] text-slate-400">{Number(day.date.slice(8))}</p>
            <div className="space-y-1 mt-1">
              {day.items.map((item) => (
                <button key={item.id} type="button" onClick={() => onEditItem(item.id)}
                  className={`block w-full text-left truncate rounded px-1.5 py-1 text-[11px] ${item.kind === 'due' ? 'bg-amber-500/15 hover:bg-amber-500/25 text-amber-200' : 'bg-blue-500/15 hover:bg-blue-500/25 text-blue-200'}`}
                  title={item.kind === 'due' ? `${item.title} — due ${formatSiteDate(item.publishedAt, { timezone, dateFormat: 'YYYY-MM-DD HH:mm' })}${item.assigneeName ? `, assigned to ${item.assigneeName}` : ''}` : `${item.title} — scheduled ${formatSiteDate(item.publishedAt, { timezone, dateFormat: 'YYYY-MM-DD HH:mm' })}`}>
                  {item.kind === 'due' ? `Due: ${item.title}` : item.title}
                </button>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
