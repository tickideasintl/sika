ALTER TABLE "invoice_payments" ADD COLUMN "has_place" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "invoice_payments" ADD COLUMN "project_id" text;--> statement-breakpoint
ALTER TABLE "invoice_payments" ADD COLUMN "project_cost_id" text;--> statement-breakpoint
ALTER TABLE "invoice_payments" ADD COLUMN "client_id" text;--> statement-breakpoint
ALTER TABLE "invoice_payments" ADD COLUMN "needs_check" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "invoice_payments" ADD CONSTRAINT "invoice_payments_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoice_payments" ADD CONSTRAINT "invoice_payments_project_cost_id_project_costs_id_fk" FOREIGN KEY ("project_cost_id") REFERENCES "public"."project_costs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoice_payments" ADD CONSTRAINT "invoice_payments_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_invoice_payments_project" ON "invoice_payments" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "idx_invoice_payments_project_cost" ON "invoice_payments" USING btree ("project_cost_id");--> statement-breakpoint
CREATE INDEX "idx_invoice_payments_client" ON "invoice_payments" USING btree ("client_id");--> statement-breakpoint
ALTER TABLE "invoice_payments" ADD CONSTRAINT "chk_invoice_payments_place" CHECK (("invoice_payments"."has_place" or ("invoice_payments"."project_id" is null and "invoice_payments"."project_cost_id" is null and "invoice_payments"."client_id" is null)) and ("invoice_payments"."project_id" is null or "invoice_payments"."client_id" is null) and not ("invoice_payments"."has_place" and "invoice_payments"."needs_check"));--> statement-breakpoint
-- Give each match its place, but only where the payment already counts there, so no figure
-- moves. Until now a whole payment could be moved off its invoice's project on purpose, so a
-- match that disagrees cannot be told from a mistake. It is marked for someone to check.
WITH "found" AS (
	SELECT
		"m"."invoice_id", "m"."transaction_id",
		"i"."project_id", "i"."project_cost_id", CASE WHEN "i"."project_id" IS NULL THEN "i"."client_id" END AS "client_id",
		"t"."project_id" IS NOT DISTINCT FROM "i"."project_id"
			AND "t"."client_id" IS NOT DISTINCT FROM (CASE WHEN "i"."project_id" IS NULL THEN "i"."client_id" END) AS "same_owner",
		"t"."project_cost_id" IS NOT DISTINCT FROM "i"."project_cost_id" AS "same_cost"
	FROM "invoice_payments" "m"
	JOIN "invoices" "i" ON "i"."id" = "m"."invoice_id"
	JOIN "transactions" "t" ON "t"."id" = "m"."transaction_id"
	WHERE CASE
		WHEN "i"."direction" = 'received' THEN "i"."project_id" IS NOT NULL AND "i"."project_cost_id" IS NOT NULL
		-- Money paid back to a client is a cost on a project, and a credit note does not say which.
		WHEN "i"."project_id" IS NOT NULL THEN "i"."credits_invoice_id" IS NULL
		ELSE "i"."client_id" IS NOT NULL
	END
)
UPDATE "invoice_payments" "m" SET
	"has_place" = "found"."same_owner",
	"project_id" = CASE WHEN "found"."same_owner" THEN "found"."project_id" END,
	"project_cost_id" = CASE WHEN "found"."same_owner" THEN "found"."project_cost_id" END,
	"client_id" = CASE WHEN "found"."same_owner" THEN "found"."client_id" END,
	"needs_check" = NOT "found"."same_owner"
FROM "found"
WHERE "m"."invoice_id" = "found"."invoice_id" AND "m"."transaction_id" = "found"."transaction_id"
	AND ("found"."same_cost" OR NOT "found"."same_owner");
