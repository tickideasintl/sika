CREATE TYPE "public"."project_cost_group" AS ENUM('samples', 'production', 'shipping', 'partners', 'other');--> statement-breakpoint
CREATE TYPE "public"."project_status" AS ENUM('active', 'finished', 'cancelled');--> statement-breakpoint
CREATE TYPE "public"."project_vat_mode" AS ENUM('none', 'plus', 'included', 'amount');--> statement-breakpoint
CREATE TABLE "project_costs" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"project_id" text NOT NULL,
	"product_id" text,
	"cost_group" "project_cost_group" NOT NULL,
	"name" text NOT NULL,
	"planned_amount" numeric(14, 4) DEFAULT '0' NOT NULL,
	"planned_currency" text,
	"planned_rate" numeric(18, 8),
	"vat_mode" "project_vat_mode" DEFAULT 'none' NOT NULL,
	"vat_rate_basis_points" integer,
	"planned_vat_amount" numeric(14, 2),
	"share_basis_points" integer DEFAULT 0 NOT NULL,
	"is_final" boolean DEFAULT false NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_project_costs_amount" CHECK ("project_costs"."planned_amount" >= 0),
	CONSTRAINT "chk_project_costs_currency" CHECK (("project_costs"."planned_currency" is null) = ("project_costs"."planned_rate" is null)),
	CONSTRAINT "chk_project_costs_rate" CHECK ("project_costs"."planned_rate" is null or "project_costs"."planned_rate" > 0),
	CONSTRAINT "chk_project_costs_share" CHECK ("project_costs"."share_basis_points" between 0 and 10000 and ("project_costs"."share_basis_points" = 0 or "project_costs"."cost_group" = 'partners')),
	CONSTRAINT "chk_project_costs_vat_rate" CHECK (("project_costs"."vat_mode" in ('plus', 'included')) = ("project_costs"."vat_rate_basis_points" is not null) and ("project_costs"."vat_rate_basis_points" is null or "project_costs"."vat_rate_basis_points" between 0 and 10000)),
	CONSTRAINT "chk_project_costs_vat_amount" CHECK (("project_costs"."vat_mode" = 'amount') = ("project_costs"."planned_vat_amount" is not null) and ("project_costs"."planned_vat_amount" is null or ("project_costs"."planned_vat_amount" >= 0 and "project_costs"."planned_vat_amount" <= "project_costs"."planned_amount"))),
	CONSTRAINT "chk_project_costs_vat_shape" CHECK ("project_costs"."vat_mode" <> 'amount' or ("project_costs"."product_id" is null and "project_costs"."cost_group" <> 'partners')),
	CONSTRAINT "chk_project_costs_product_group" CHECK ("project_costs"."product_id" is null or "project_costs"."cost_group" = 'production')
);
--> statement-breakpoint
CREATE TABLE "project_products" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"project_id" text NOT NULL,
	"name" text NOT NULL,
	"quantity" integer NOT NULL,
	"unit_price" numeric(14, 4),
	"vat_mode" "project_vat_mode" DEFAULT 'none' NOT NULL,
	"vat_rate_basis_points" integer,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_project_products_quantity" CHECK ("project_products"."quantity" > 0),
	CONSTRAINT "chk_project_products_price" CHECK ("project_products"."unit_price" is null or "project_products"."unit_price" >= 0),
	CONSTRAINT "chk_project_products_vat" CHECK ("project_products"."vat_mode" <> 'amount' and ("project_products"."vat_mode" = 'none') = ("project_products"."vat_rate_basis_points" is null)),
	CONSTRAINT "chk_project_products_vat_rate" CHECK ("project_products"."vat_rate_basis_points" is null or "project_products"."vat_rate_basis_points" between 0 and 10000)
);
--> statement-breakpoint
CREATE TABLE "projects" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"workspace_id" text NOT NULL,
	"client_id" text,
	"name" text NOT NULL,
	"status" "project_status" DEFAULT 'active' NOT NULL,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "transactions" DROP CONSTRAINT "chk_transactions_vat_settlement";--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN "project_id" text;--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN "project_cost_id" text;--> statement-breakpoint
ALTER TABLE "project_costs" ADD CONSTRAINT "project_costs_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_costs" ADD CONSTRAINT "project_costs_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_costs" ADD CONSTRAINT "project_costs_product_id_project_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."project_products"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_products" ADD CONSTRAINT "project_products_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_products" ADD CONSTRAINT "project_products_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_project_costs_project" ON "project_costs" USING btree ("project_id");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_project_costs_product" ON "project_costs" USING btree ("product_id");--> statement-breakpoint
CREATE INDEX "idx_project_products_project" ON "project_products" USING btree ("project_id");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_projects_workspace_name" ON "projects" USING btree ("workspace_id",lower("name"));--> statement-breakpoint
CREATE INDEX "idx_projects_workspace_status" ON "projects" USING btree ("workspace_id","status");--> statement-breakpoint
CREATE INDEX "idx_projects_client" ON "projects" USING btree ("client_id");--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_project_cost_id_project_costs_id_fk" FOREIGN KEY ("project_cost_id") REFERENCES "public"."project_costs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_transactions_workspace_project" ON "transactions" USING btree ("workspace_id","project_id");--> statement-breakpoint
CREATE INDEX "idx_transactions_project_cost" ON "transactions" USING btree ("project_cost_id");--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "chk_transactions_project_client" CHECK ("transactions"."project_id" is null or "transactions"."client_id" is null);--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "chk_transactions_project_type" CHECK ("transactions"."project_id" is null or "transactions"."type" <> 'giving');--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "chk_transactions_vat_settlement" CHECK (not "transactions"."vat_settlement" or ("transactions"."vat_amount" is not null and "transactions"."vat_amount" = "transactions"."amount" and "transactions"."client_id" is null and "transactions"."project_id" is null));