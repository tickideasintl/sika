CREATE TYPE "public"."invoice_direction" AS ENUM('sent', 'received');--> statement-breakpoint
CREATE TYPE "public"."vat_basis" AS ENUM('invoices', 'payments');--> statement-breakpoint
CREATE TABLE "invoice_payments" (
	"invoice_id" text NOT NULL,
	"transaction_id" text NOT NULL,
	"workspace_id" text NOT NULL,
	"amount" numeric(10, 2) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "invoice_payments_pk" PRIMARY KEY("invoice_id","transaction_id"),
	CONSTRAINT "chk_invoice_payments_amount" CHECK ("invoice_payments"."amount" > 0)
);
--> statement-breakpoint
CREATE TABLE "invoices" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"direction" "invoice_direction" NOT NULL,
	"project_id" text,
	"project_cost_id" text,
	"client_id" text,
	"party" text NOT NULL,
	"number" text NOT NULL,
	"issue_date" date NOT NULL,
	"vat_date" date NOT NULL,
	"amount" numeric(14, 2) NOT NULL,
	"vat_amount" numeric(14, 2) NOT NULL,
	"credits_invoice_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_invoices_amount" CHECK ("invoices"."amount" > 0),
	CONSTRAINT "chk_invoices_vat" CHECK ("invoices"."vat_amount" >= 0 and "invoices"."vat_amount" <= "invoices"."amount"),
	CONSTRAINT "chk_invoices_cost" CHECK ("invoices"."project_cost_id" is null or "invoices"."direction" = 'received'),
	CONSTRAINT "chk_invoices_client" CHECK ("invoices"."client_id" is null or ("invoices"."direction" = 'sent' and "invoices"."project_id" is null)),
	CONSTRAINT "chk_invoices_credits_itself" CHECK ("invoices"."credits_invoice_id" <> "invoices"."id")
);
--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "vat_basis" "vat_basis";--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "vat_quarter_ends" smallint;--> statement-breakpoint
ALTER TABLE "invoice_payments" ADD CONSTRAINT "invoice_payments_invoice_id_invoices_id_fk" FOREIGN KEY ("invoice_id") REFERENCES "public"."invoices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoice_payments" ADD CONSTRAINT "invoice_payments_transaction_id_transactions_id_fk" FOREIGN KEY ("transaction_id") REFERENCES "public"."transactions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoice_payments" ADD CONSTRAINT "invoice_payments_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_project_cost_id_project_costs_id_fk" FOREIGN KEY ("project_cost_id") REFERENCES "public"."project_costs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_credits_invoice_id_invoices_id_fk" FOREIGN KEY ("credits_invoice_id") REFERENCES "public"."invoices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_invoice_payments_transaction" ON "invoice_payments" USING btree ("transaction_id");--> statement-breakpoint
CREATE INDEX "idx_invoice_payments_workspace" ON "invoice_payments" USING btree ("workspace_id");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_invoices_sent_number" ON "invoices" USING btree ("workspace_id",lower("number"),("credits_invoice_id" is null)) WHERE "invoices"."direction" = 'sent';--> statement-breakpoint
CREATE UNIQUE INDEX "idx_invoices_received_number" ON "invoices" USING btree ("workspace_id",lower("party"),lower("number"),("credits_invoice_id" is null)) WHERE "invoices"."direction" = 'received';--> statement-breakpoint
CREATE INDEX "idx_invoices_workspace_vat_date" ON "invoices" USING btree ("workspace_id","vat_date");--> statement-breakpoint
CREATE INDEX "idx_invoices_project" ON "invoices" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "idx_invoices_credits" ON "invoices" USING btree ("credits_invoice_id");--> statement-breakpoint
ALTER TABLE "workspaces" ADD CONSTRAINT "chk_workspaces_vat_quarter_ends" CHECK ("workspaces"."vat_quarter_ends" is null or "workspaces"."vat_quarter_ends" between 0 and 2);