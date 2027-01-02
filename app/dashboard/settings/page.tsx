import { BudgetManagement } from "@/components/dashboard/budget-management";
import { ProjectedIncomeManagement } from "@/components/dashboard/projected-income-management";
import { CategoryManagement } from "@/components/dashboard/category-management";
import { GoalsManagement } from "@/components/dashboard/goals-management";
import { AIProviderSettings } from "@/components/dashboard/ai-provider-settings";
import { PageHeader } from "@/components/dashboard/page-header";
import { SettingsNav, type SettingsSection } from "@/components/dashboard/settings-nav";
import { TransactionRulesManagement } from "@/components/dashboard/transaction-rules-management";
import { PushNotificationSettings } from "@/components/dashboard/push-notification-settings";
import { EmailNotificationSettings } from "@/components/dashboard/email-notification-settings";
import { BackupStatusSettings } from "@/components/dashboard/backup-status-settings";
import { PasswordSettings } from "@/components/dashboard/password-settings";
import { BudgetVatNote } from "@/components/dashboard/vat/budget-vat-note";
import { VatSettings } from "@/components/dashboard/vat/vat-settings";
import { WorkspaceCurrencySettings } from "@/components/dashboard/workspace-currency-settings";
import { WorkspaceYearSettings } from "@/components/dashboard/workspace-year-settings";
import { WorkspaceMembersSettings } from "@/components/dashboard/workspace-members-settings";

const sections: SettingsSection[] = [
  { id: "budgets", label: "Budgets" },
  { id: "projected-income", label: "Projected income" },
  { id: "goals", label: "Goals" },
  { id: "categories", label: "Categories" },
  { id: "transaction-rules", label: "Transaction rules" },
  { id: "notifications", label: "Notifications" },
  { id: "ai-provider", label: "AI provider" },
  { id: "currency", label: "Currency" },
  { id: "year-ends", label: "Year ends" },
  { id: "vat", label: "VAT" },
  { id: "workspace-members", label: "Workspace members" },
  { id: "password", label: "Password" },
  { id: "data-resilience", label: "Data resilience" },
];

export default function SettingsPage() {
  return (
    <div className="flex flex-col gap-[22px] pb-4">
      <PageHeader kicker="Account" title="Settings" />

      <div className="grid items-start gap-5 lg:grid-cols-[200px_minmax(0,1fr)] lg:gap-[22px]">
        <SettingsNav sections={sections} />

        <div className="flex min-w-0 flex-col gap-[18px]">
          <section id="budgets" tabIndex={-1} className="scroll-mt-6 space-y-4">
            <div>
              <h2 className="font-display text-base font-semibold tracking-[-0.015em]">
                Budgets
              </h2>
              <p className="mt-1 text-[12.5px] text-muted-foreground">
                Set monthly, quarterly, or yearly targets for expenses and giving.
              </p>
            </div>
            <BudgetVatNote />
            <BudgetManagement />
          </section>

          <section id="projected-income" tabIndex={-1} className="scroll-mt-6 space-y-4">
            <div>
              <h2 className="font-display text-base font-semibold tracking-[-0.015em]">
                Projected income
              </h2>
              <p className="mt-1 text-[12.5px] text-muted-foreground">
                Set what you expect to receive this period, then compare it with
                recorded income. Personal and business workspaces each keep their
                own projections.
              </p>
            </div>
            <ProjectedIncomeManagement />
          </section>

          <section id="goals" tabIndex={-1} className="scroll-mt-6 space-y-4">
            <div>
              <h2 className="font-display text-base font-semibold tracking-[-0.015em]">
                Goals
              </h2>
              <p className="mt-1 text-[12.5px] text-muted-foreground">
                Create savings targets and track progress toward your important
                milestones.
              </p>
            </div>
            <GoalsManagement />
          </section>

          <section id="categories" tabIndex={-1} className="scroll-mt-6 space-y-4">
            <div>
              <h2 className="font-display text-base font-semibold tracking-[-0.015em]">
                Categories
              </h2>
              <p className="mt-1 text-[12.5px] text-muted-foreground">
                Add or update custom categories to match your real spending and
                giving habits.
              </p>
            </div>
            <CategoryManagement />
          </section>

          <section id="transaction-rules" tabIndex={-1} className="scroll-mt-6 space-y-4">
            <div>
              <h2 className="font-display text-base font-semibold tracking-[-0.015em]">
                Transaction rules
              </h2>
              <p className="mt-1 text-[12.5px] text-muted-foreground">
                Classify future imports from familiar payees or note text. Lower-priority numbers run first, and only the first matching rule applies.
              </p>
            </div>
            <TransactionRulesManagement />
          </section>

          <section id="notifications" tabIndex={-1} className="scroll-mt-6 space-y-[18px]">
            <PushNotificationSettings />
            <EmailNotificationSettings />
          </section>

          <section id="ai-provider" tabIndex={-1} className="scroll-mt-6">
            <AIProviderSettings />
          </section>

          <section id="currency" tabIndex={-1} className="scroll-mt-6">
            <WorkspaceCurrencySettings />
          </section>

          <section id="year-ends" tabIndex={-1} className="scroll-mt-6">
            <WorkspaceYearSettings />
          </section>

          <VatSettings />

          <section id="workspace-members" tabIndex={-1} className="scroll-mt-6">
            <WorkspaceMembersSettings />
          </section>

          <section id="password" tabIndex={-1} className="scroll-mt-6">
            <PasswordSettings />
          </section>

          <section id="data-resilience" tabIndex={-1} className="scroll-mt-6">
            <BackupStatusSettings />
          </section>
        </div>
      </div>
    </div>
  );
}
