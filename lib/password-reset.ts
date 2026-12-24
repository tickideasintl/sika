import nodemailer from "nodemailer";
import { and, eq, like } from "drizzle-orm";
import { db } from "@/db/client";
import { verifications } from "@/db/schema";
import { deliveryConfiguration, escapeHtml } from "@/lib/email-notifications";
import { sanitizeCallbackUrl, withCallbackUrl } from "@/lib/auth-redirect";
import { checkRateLimit } from "@/lib/rate-limit";

export const RESET_LINK_LIFETIME_SECONDS = 60 * 60;
const MAX_EMAILS_PER_LIFETIME = 3;

/**
 * Better Auth limits reset requests by IP address. This also caps the emails
 * one account can receive, so rotating addresses cannot flood an inbox. The
 * request still reports success, which keeps the cap from revealing accounts.
 */
export async function sendPasswordResetEmail({
  user,
  url,
}: {
  user: { id: string; email: string };
  url: string;
}) {
  const { success } = checkRateLimit(`password-reset:${user.id}`, {
    limit: MAX_EMAILS_PER_LIFETIME,
    windowMs: RESET_LINK_LIFETIME_SECONDS * 1000,
  });
  if (!success) return;

  const config = deliveryConfiguration();
  const link = new URL(url);
  // Anyone can request a reset, so the landing page is fixed here. Only the
  // destination after signing in comes from the request.
  const requested = new URL(link.searchParams.get("callbackURL") ?? "", config.siteUrl);
  const callbackUrl = sanitizeCallbackUrl(requested.searchParams.get("callbackUrl"));
  link.searchParams.set("callbackURL", withCallbackUrl("/auth/reset-password", callbackUrl));

  await nodemailer.createTransport(config.smtpUrl).sendMail({
    from: config.from,
    to: user.email,
    subject: "Reset your Sika password",
    text: `Someone asked to reset the password for your Sika account.\n\nChoose a new password:\n${link.href}\n\nThe link works once and expires in 1 hour. If you did not ask for this, ignore this email and your password will stay the same.`,
    html: `<div style="font-family:system-ui,sans-serif;line-height:1.5;color:#18181b"><h1 style="font-size:20px">Reset your Sika password</h1><p>Someone asked to reset the password for your Sika account.</p><p><a href="${escapeHtml(link.href)}">Choose a new password</a></p><p style="color:#71717a;font-size:13px">The link works once and expires in 1 hour. If you did not ask for this, ignore this email and your password will stay the same.</p></div>`,
  });
}

/** Better Auth leaves a user's other unused reset links valid until they expire. */
export async function revokePasswordResetLinks(userId: string) {
  await db
    .delete(verifications)
    .where(and(eq(verifications.value, userId), like(verifications.identifier, "reset-password:%")));
}
