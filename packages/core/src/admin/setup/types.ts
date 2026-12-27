export interface SystemHealthReport {
  isInstalled: boolean;
  nodeVersion: string;
  isNodeSupported: boolean;
  experimentalPostgres?: boolean;
  experimentalMysql?: boolean;
  /** Set when the server's environment already names a database server. */
  configuredDatabase?: 'postgres' | 'mysql' | null;
  /** False when MAYO_TELEMETRY=off; the opt-in checkbox is then hidden. */
  telemetryAvailable?: boolean;
  permissions: {
    dataDirectoryWritable: boolean;
    uploadsDirectoryWritable: boolean;
  };
}

export interface SetupFormData {
  databaseType: 'sqlite' | 'postgres' | 'mysql';
  databaseUrl: string;
  siteTitle: string;
  tagline: string;
  timezone: string;
  adminUsername: string;
  adminEmail: string;
  adminPassword: string;
  confirmPassword: string;
  brandName: string;
  primaryColor: string;
  logoUrl: string;
  telemetry: boolean;
  /** "What are you building?" Empty means no choice. */
  siteKind: '' | 'blog' | 'business' | 'shop' | 'portfolio' | 'course';
  /** The one-time setup code Mayo printed at start (also in data/setup-token). */
  setupCode: string;
}
