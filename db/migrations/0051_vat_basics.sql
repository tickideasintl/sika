ALTER TABLE "transactions" ADD COLUMN "vat_amount" numeric(10, 2);--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN "vat_settlement" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "vat_start_date" date;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "vat_opening_balance" numeric(14, 2) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "chk_transactions_vat_amount" CHECK ("transactions"."vat_amount" is null or ("transactions"."vat_amount" >= 0 and "transactions"."vat_amount" <= "transactions"."amount" and "transactions"."type" <> 'giving'));--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "chk_transactions_vat_settlement" CHECK (not "transactions"."vat_settlement" or ("transactions"."vat_amount" is not null and "transactions"."vat_amount" = "transactions"."amount" and "transactions"."client_id" is null));