export interface SystemHealthReport {
  isInstalled: boolean;
  nodeVersion: string;
  isNodeSupported: boolean;
  experimentalPostgres?: boolean;
  experimentalMysql?: boolean;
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
  adminUsername: string;
  adminEmail: string;
  adminPassword: string;
  confirmPassword: string;
  brandName: string;
  primaryColor: string;
  logoUrl: string;
  telemetry: boolean;
  /** The one-time setup code Mayo printed at start (also in data/setup-token). */
  setupCode: string;
}
