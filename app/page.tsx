import Link from "next/link";
import { redirect } from "next/navigation";
import { AuthShell } from "@/components/auth/auth-shell";
import { LoginForm } from "@/app/auth/login/login-form";
import { isAuthenticated } from "@/lib/auth-server";
import { sanitizeCallbackUrl } from "@/lib/auth-redirect";
import { emailNotificationsConfigured } from "@/lib/email-notifications";
import { getRegistrationState } from "@/lib/registration";

export const dynamic = "force-dynamic";

export default async function Home({
  searchParams,
}: {
  searchParams: Promise<{ callbackUrl?: string }>;
}) {
  const [{ callbackUrl }, authenticated, registrationState] = await Promise.all([
    searchParams,
    isAuthenticated(),
    getRegistrationState(),
  ]);

  const safeCallbackUrl = sanitizeCallbackUrl(callbackUrl);

  if (authenticated) {
    redirect(safeCallbackUrl);
  }

  return (
    <AuthShell>
      <LoginForm callbackUrl={safeCallbackUrl} canEmailReset={emailNotificationsConfigured()} />

      {registrationState === "available" && (
        <p className="mt-7 text-[13.5px] text-muted-foreground">
          First time setting up?{" "}
          <Link
            href="/auth/signup"
            className="font-medium text-brand transition-colors hover:text-foreground"
          >
            Set up Sika
          </Link>
        </p>
      )}
    </AuthShell>
  );
}
