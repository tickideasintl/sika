ALTER TABLE "account_transfers" ADD COLUMN "from_import_fingerprint" text;--> statement-breakpoint
ALTER TABLE "account_transfers" ADD COLUMN "to_import_fingerprint" text;--> statement-breakpoint
CREATE UNIQUE INDEX "idx_account_transfers_from_import_fingerprint" ON "account_transfers" USING btree ("workspace_id","from_import_fingerprint");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_account_transfers_to_import_fingerprint" ON "account_transfers" USING btree ("workspace_id","to_import_fingerprint");