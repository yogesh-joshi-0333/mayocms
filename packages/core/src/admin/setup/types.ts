export interface SystemHealthReport {
  isInstalled: boolean;
  nodeVersion: string;
  isNodeSupported: boolean;
  experimentalPostgres?: boolean;
  experimentalMysql?: boolean;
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
}
