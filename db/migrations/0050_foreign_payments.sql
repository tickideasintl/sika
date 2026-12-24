ALTER TABLE "transactions" ADD COLUMN "original_currency" text;--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN "original_amount" numeric(19, 4);--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN "fee_amount" numeric(10, 2);--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "chk_transactions_original_pair" CHECK (("transactions"."original_currency" is null) = ("transactions"."original_amount" is null));--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "chk_transactions_original_amount" CHECK ("transactions"."original_amount" > 0);--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "chk_transactions_fee_amount" CHECK ("transactions"."fee_amount" is null or ("transactions"."original_amount" is not null and "transactions"."fee_amount" > 0 and "transactions"."fee_amount" < "transactions"."amount"));