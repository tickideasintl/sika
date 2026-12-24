import Link from "next/link";
import { redirect } from "next/navigation";
import { isAuthenticated } from "@/lib/auth-server";
import { sanitizeCallbackUrl } from "@/lib/auth-redirect";
import { emailNotificationsConfigured } from "@/lib/email-notifications";
import { getRegistrationState } from "@/lib/registration";
import { LoginForm } from "./login-form";

export const dynamic = "force-dynamic";

export default async function LoginPage({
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
    <>
      <LoginForm callbackUrl={safeCallbackUrl} canEmailReset={emailNotificationsConfigured()} />

      {registrationState === "available" && (
        <p className="mt-7 text-[13.5px] text-muted-foreground">
          New here?{" "}
          <Link
            href="/auth/signup"
            className="font-medium text-brand transition-colors hover:text-foreground"
          >
            Create an account
          </Link>
        </p>
      )}
    </>
  );
}
