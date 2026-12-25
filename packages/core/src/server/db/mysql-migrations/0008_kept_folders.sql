CREATE TABLE `kept_folders` (
  `path` varchar(255) NOT NULL,
  `mac` varchar(64) NOT NULL,
  `data` longtext NOT NULL,
  `updated_at` varchar(64) NOT NULL,
  PRIMARY KEY (`path`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
