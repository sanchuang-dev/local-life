-- LL-OPS-003 (#344): one explicit operator Enterprise WeChat contact QR per community.
--
-- Additive only:
--   * `community_id` is the primary key, so a community cannot have two defaults;
--   * `staff_account_id` references the existing staff identity, never a copy;
--   * only a remote image URL is stored (no binary upload pipeline exists);
--   * no seed data: an unconfigured community shows no resident entry.
CREATE TABLE `community_operator_contacts` (
	`community_id` text PRIMARY KEY NOT NULL,
	`staff_account_id` text NOT NULL,
	`qr_image_url` text NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`updated_by_user_id` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`community_id`) REFERENCES `communities`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`staff_account_id`) REFERENCES `staff_accounts`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`updated_by_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "community_operator_contacts_qr_check" CHECK(length(trim(`qr_image_url`)) BETWEEN 1 AND 2048)
);
--> statement-breakpoint
CREATE INDEX `community_operator_contact_staff_idx` ON `community_operator_contacts` (`staff_account_id`);
