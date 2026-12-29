CREATE TABLE `buy_list_items` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`name` text NOT NULL,
	`part_number` text,
	`vendor` text,
	`product_url` text,
	`hawk_cad_url` text,
	`quantity` integer NOT NULL,
	`notes` text,
	`status` text DEFAULT 'needed' NOT NULL,
	`created_by` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `idx_buy_list_items_project_status` ON `buy_list_items` (`project_id`,`status`);