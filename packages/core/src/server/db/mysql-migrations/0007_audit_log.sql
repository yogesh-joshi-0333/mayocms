CREATE TABLE `audit_log` (
  `seq` bigint AUTO_INCREMENT NOT NULL,
  `at` varchar(64) NOT NULL,
  `actor_id` varchar(255),
  `action` varchar(255) NOT NULL,
  `target_type` varchar(255) NOT NULL,
  `target_id` varchar(255),
  `details` longtext,
  `prev_hash` varchar(64) NOT NULL,
  `hash` varchar(64) NOT NULL,
  PRIMARY KEY (`seq`),
  INDEX `idx_audit_log_at` (`at`),
  INDEX `idx_audit_log_target` (`target_type`,`target_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
