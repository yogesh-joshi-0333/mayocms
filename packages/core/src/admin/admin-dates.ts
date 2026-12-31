import { formatSiteDate, formatSiteDateTime, type SiteDateSettings } from '../shared/site-date';

/** The site's time zone and date format, for components that do not receive the settings. */
let current: SiteDateSettings = {};

export function setAdminDates(settings: SiteDateSettings): void {
  current = settings;
}

/** Date and time the way the site shows them, so every admin screen agrees. */
export function adminDateTime(value: string | number | Date | null | undefined): string {
  return formatSiteDateTime(value, current);
}

export function adminDate(value: string | number | Date | null | undefined): string {
  return formatSiteDate(value, current);
}
