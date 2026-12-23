CREATE TABLE "allocation_buckets" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"plan_version_id" text NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"basis_points" integer NOT NULL,
	"sort_order" integer NOT NULL,
	"is_tithe" boolean DEFAULT false NOT NULL,
	"is_giving_reserve" boolean DEFAULT false NOT NULL,
	"linked_budget_id" text,
	"linked_goal_id" text,
	"linked_giving_recipient_id" text,
	"linked_giving_designation_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_allocation_bucket_basis_points" CHECK ("allocation_buckets"."basis_points" > 0 and "allocation_buckets"."basis_points" <= 10000)
);
--> statement-breakpoint
CREATE TABLE "allocation_plan_versions" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"workspace_id" text NOT NULL,
	"name" text NOT NULL,
	"preset_key" text,
	"effective_date" date NOT NULL,
	"income_basis" text NOT NULL,
	"eligible_categories" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"include_reimbursements" boolean DEFAULT false NOT NULL,
	"rounding_bucket_key" text,
	"is_active" boolean DEFAULT true NOT NULL,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_allocation_plan_income_basis" CHECK ("allocation_plan_versions"."income_basis" in ('net', 'gross'))
);
--> statement-breakpoint
CREATE TABLE "income_allocations" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"source_transaction_id" text NOT NULL,
	"plan_version_id" text NOT NULL,
	"bucket_id" text NOT NULL,
	"entry_type" text NOT NULL,
	"amount_minor" bigint NOT NULL,
	"currency" text NOT NULL,
	"basis_points_applied" integer NOT NULL,
	"linked_giving_transaction_id" text,
	"note" text,
	"effective_date" date NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_income_allocations_entry_type" CHECK ("income_allocations"."entry_type" in ('allocation', 'adjustment', 'fulfillment'))
);
--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN "gross_income_amount" numeric(10, 2);--> statement-breakpoint
ALTER TABLE "allocation_buckets" ADD CONSTRAINT "allocation_buckets_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "allocation_buckets" ADD CONSTRAINT "allocation_buckets_plan_version_id_allocation_plan_versions_id_fk" FOREIGN KEY ("plan_version_id") REFERENCES "public"."allocation_plan_versions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "allocation_buckets" ADD CONSTRAINT "allocation_buckets_linked_budget_id_budgets_id_fk" FOREIGN KEY ("linked_budget_id") REFERENCES "public"."budgets"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "allocation_buckets" ADD CONSTRAINT "allocation_buckets_linked_goal_id_goals_id_fk" FOREIGN KEY ("linked_goal_id") REFERENCES "public"."goals"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "allocation_buckets" ADD CONSTRAINT "allocation_buckets_linked_giving_recipient_id_giving_recipients_id_fk" FOREIGN KEY ("linked_giving_recipient_id") REFERENCES "public"."giving_recipients"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "allocation_buckets" ADD CONSTRAINT "allocation_buckets_linked_giving_designation_id_giving_designations_id_fk" FOREIGN KEY ("linked_giving_designation_id") REFERENCES "public"."giving_designations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "allocation_plan_versions" ADD CONSTRAINT "allocation_plan_versions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "allocation_plan_versions" ADD CONSTRAINT "allocation_plan_versions_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "income_allocations" ADD CONSTRAINT "income_allocations_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "income_allocations" ADD CONSTRAINT "income_allocations_plan_version_id_allocation_plan_versions_id_fk" FOREIGN KEY ("plan_version_id") REFERENCES "public"."allocation_plan_versions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "income_allocations" ADD CONSTRAINT "income_allocations_bucket_id_allocation_buckets_id_fk" FOREIGN KEY ("bucket_id") REFERENCES "public"."allocation_buckets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "idx_allocation_buckets_version_key" ON "allocation_buckets" USING btree ("plan_version_id","key");--> statement-breakpoint
CREATE INDEX "idx_allocation_buckets_workspace" ON "allocation_buckets" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "idx_allocation_plan_workspace_date" ON "allocation_plan_versions" USING btree ("workspace_id","effective_date","created_at");--> statement-breakpoint
CREATE INDEX "idx_income_allocations_workspace_source" ON "income_allocations" USING btree ("workspace_id","source_transaction_id");--> statement-breakpoint
CREATE INDEX "idx_income_allocations_workspace_gift" ON "income_allocations" USING btree ("workspace_id","linked_giving_transaction_id");--> statement-breakpoint
CREATE INDEX "idx_income_allocations_workspace_created" ON "income_allocations" USING btree ("workspace_id","created_at");