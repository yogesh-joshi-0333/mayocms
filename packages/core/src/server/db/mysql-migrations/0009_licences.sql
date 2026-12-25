CREATE TABLE `licences` (
  `id` varchar(255) NOT NULL,
  `origin` varchar(255) NOT NULL,
  `site` varchar(255) NOT NULL,
  `sealed_key` longtext NOT NULL,
  `updated_at` varchar(64) NOT NULL,
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
