import Link from "next/link";
import { emailNotificationsConfigured } from "@/lib/email-notifications";
import { ResetPasswordForm } from "./reset-password-form";

export const dynamic = "force-dynamic";

export default async function ResetPasswordPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string }>;
}) {
  const { token } = await searchParams;
  if (token) return <ResetPasswordForm token={token} />;

  const canEmailReset = emailNotificationsConfigured();
  return (
    <>
      <h1 className="font-display text-[28px] font-semibold leading-[1.1] tracking-[-0.03em] sm:text-[32px]">
        This link no longer works
      </h1>
      <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
        Reset links work once and expire after 1 hour.
      </p>
      <p className="mt-7 text-[13.5px] text-muted-foreground">
        <Link
          href={canEmailReset ? "/auth/forgot-password" : "/auth/login"}
          className="font-medium text-brand transition-colors hover:text-foreground"
        >
          {canEmailReset ? "Request a new link" : "Back to sign in"}
        </Link>
      </p>
    </>
  );
}
