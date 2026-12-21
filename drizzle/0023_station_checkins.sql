CREATE TABLE `station_checkins` (
	`machine_id` text NOT NULL,
	`user_id` text NOT NULL,
	`shop_day` text NOT NULL,
	PRIMARY KEY(`machine_id`, `shop_day`, `user_id`),
	FOREIGN KEY (`machine_id`) REFERENCES `equipment`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`onshape_user_id`) ON UPDATE no action ON DELETE cascade
);
