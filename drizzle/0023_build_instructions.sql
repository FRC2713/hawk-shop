CREATE TABLE `instruction_parts` (
	`set_id` text NOT NULL,
	`part_key` text NOT NULL,
	`position` integer NOT NULL,
	`name` text NOT NULL,
	`part_number` text,
	`quantity` integer NOT NULL,
	`standard` integer DEFAULT false NOT NULL,
	`node_names` text NOT NULL,
	`image_url` text,
	PRIMARY KEY(`set_id`, `part_key`),
	FOREIGN KEY (`set_id`) REFERENCES `instruction_sets`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `instruction_sets` (
	`id` text PRIMARY KEY NOT NULL,
	`title` text NOT NULL,
	`project_id` text,
	`document_id` text NOT NULL,
	`version_id` text NOT NULL,
	`element_id` text NOT NULL,
	`assembly_name` text NOT NULL,
	`version_name` text,
	`status` text NOT NULL,
	`status_detail` text,
	`status_at` text NOT NULL,
	`model_path` text,
	`overview_image_url` text,
	`explode` text,
	`summary` text,
	`before_you_start` text DEFAULT '' NOT NULL,
	`part_count` integer DEFAULT 0 NOT NULL,
	`written_with` text,
	`written_at` text,
	`created_by` text,
	`created_by_name` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `instruction_sets_created` ON `instruction_sets` (`created_at`);--> statement-breakpoint
CREATE TABLE `instruction_steps` (
	`set_id` text NOT NULL,
	`step_key` text NOT NULL,
	`position` integer NOT NULL,
	`name` text NOT NULL,
	`quantity` integer DEFAULT 1 NOT NULL,
	`node_names` text NOT NULL,
	`contents` text NOT NULL,
	`image_url` text,
	`title` text,
	`instructions` text,
	`tips` text,
	`warnings` text,
	`additions` text DEFAULT '' NOT NULL,
	PRIMARY KEY(`set_id`, `step_key`),
	FOREIGN KEY (`set_id`) REFERENCES `instruction_sets`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `instruction_template` (
	`id` text PRIMARY KEY NOT NULL,
	`before_you_start` text DEFAULT '' NOT NULL,
	`step_additions` text DEFAULT '' NOT NULL,
	`updated_by` text,
	`updated_at` text NOT NULL
);
