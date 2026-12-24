import { redirect } from "next/navigation";
import { sanitizeCallbackUrl, withCallbackUrl } from "@/lib/auth-redirect";
import { emailNotificationsConfigured } from "@/lib/email-notifications";
import { ForgotPasswordForm } from "./forgot-password-form";

export const dynamic = "force-dynamic";

export default async function ForgotPasswordPage({
  searchParams,
}: {
  searchParams: Promise<{ callbackUrl?: string }>;
}) {
  const callbackUrl = sanitizeCallbackUrl((await searchParams).callbackUrl);
  if (!emailNotificationsConfigured()) redirect(withCallbackUrl("/auth/login", callbackUrl));
  return <ForgotPasswordForm callbackUrl={callbackUrl} />;
}
