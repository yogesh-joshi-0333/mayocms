-- Stored answers for Idempotency-Key API writes; the key itself is only kept hashed in id.
CREATE TABLE `idempotency_keys` (
  `id` varchar(255) NOT NULL,
  `scope` varchar(255) NOT NULL,
  `method` varchar(16) NOT NULL,
  `path` varchar(768) NOT NULL,
  `request_hash` varchar(64) NOT NULL,
  `status` varchar(32) NOT NULL DEFAULT 'in_progress',
  `response_status` int,
  `response_body` longtext,
  `response_content_type` varchar(255),
  `created_at` varchar(64) NOT NULL,
  `expires_at` varchar(64) NOT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_idempotency_keys_expires_at` (`expires_at`),
  KEY `idx_idempotency_keys_scope` (`scope`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
