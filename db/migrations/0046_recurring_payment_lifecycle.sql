CREATE TABLE "recurring_money_amount_changes" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"workspace_id" text NOT NULL,
	"recurring_money_id" text NOT NULL,
	"amount" numeric(10, 2) NOT NULL,
	"effective_from" date NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_recurring_money_amount_changes_positive" CHECK ("recurring_money_amount_changes"."amount" > 0)
);
--> statement-breakpoint
ALTER TABLE "recurring_outgoings" ADD COLUMN "start_date" date;--> statement-breakpoint
ALTER TABLE "recurring_outgoings" ADD COLUMN "end_date" date;--> statement-breakpoint
ALTER TABLE "recurring_money_amount_changes" ADD CONSTRAINT "recurring_money_amount_changes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recurring_money_amount_changes" ADD CONSTRAINT "recurring_money_amount_changes_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recurring_money_amount_changes" ADD CONSTRAINT "recurring_money_amount_changes_recurring_money_id_recurring_outgoings_id_fk" FOREIGN KEY ("recurring_money_id") REFERENCES "public"."recurring_outgoings"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "idx_recurring_money_amount_changes_effective" ON "recurring_money_amount_changes" USING btree ("recurring_money_id","effective_from");--> statement-breakpoint
CREATE INDEX "idx_recurring_money_amount_changes_workspace" ON "recurring_money_amount_changes" USING btree ("workspace_id","recurring_money_id");--> statement-breakpoint
ALTER TABLE "recurring_outgoings" ADD CONSTRAINT "chk_recurring_outgoings_date_range" CHECK ("recurring_outgoings"."start_date" IS NULL OR "recurring_outgoings"."end_date" IS NULL OR "recurring_outgoings"."start_date" <= "recurring_outgoings"."end_date");