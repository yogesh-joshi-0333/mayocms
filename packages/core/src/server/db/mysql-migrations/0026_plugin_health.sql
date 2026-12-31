-- Plugin failure record (task 134): one row per plugin instead of one JSON
-- value in site_settings. Older settings records are imported by the health
-- service on first read. No foreign key: it outlives a keep-data uninstall.
CREATE TABLE `plugin_health` (
  `slug` varchar(255) NOT NULL,
  `failures` int NOT NULL DEFAULT 0,
  `last_failure_at` varchar(64),
  `crashes` longtext NOT NULL,
  `updated_at` varchar(64) NOT NULL,
  PRIMARY KEY (`slug`),
  KEY `idx_plugin_health_last_failure_at` (`last_failure_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
