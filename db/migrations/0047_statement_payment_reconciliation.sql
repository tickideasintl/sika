ALTER TABLE "debt_payments" ADD COLUMN "statement_id" text;--> statement-breakpoint
ALTER TABLE "debt_statements" ADD COLUMN "payment_evidence" jsonb;--> statement-breakpoint
ALTER TABLE "debt_payments" ADD CONSTRAINT "debt_payments_statement_id_debt_statements_id_fk" FOREIGN KEY ("statement_id") REFERENCES "public"."debt_statements"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_debt_payments_statement" ON "debt_payments" USING btree ("statement_id");