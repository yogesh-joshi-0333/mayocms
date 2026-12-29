-- Public addresses that answered 404, counted for the redirect manager (#118). No IP or user agent.
CREATE TABLE `not_found_log` (
  `path` varchar(768) NOT NULL,
  `hits` int NOT NULL DEFAULT 1,
  `first_seen_at` varchar(64) NOT NULL,
  `last_seen_at` varchar(64) NOT NULL,
  PRIMARY KEY (`path`),
  KEY `idx_not_found_log_hits` (`hits`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
