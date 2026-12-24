import { redirect } from "next/navigation";
import { emailNotificationsConfigured } from "@/lib/email-notifications";
import { ForgotPasswordForm } from "./forgot-password-form";

export const dynamic = "force-dynamic";

export default function ForgotPasswordPage() {
  if (!emailNotificationsConfigured()) redirect("/auth/login");
  return <ForgotPasswordForm />;
}
