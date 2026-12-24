"use client";

import { useState } from "react";
import Link from "next/link";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { authClient } from "@/lib/auth-client";
import { withCallbackUrl } from "@/lib/auth-redirect";
import { useToast } from "@/hooks/use-toast";

export function ForgotPasswordForm({ callbackUrl }: { callbackUrl: string }) {
  const [email, setEmail] = useState("");
  const [requestedFor, setRequestedFor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const { toast } = useToast();

  const requestReset = async (event: React.FormEvent) => {
    event.preventDefault();
    setLoading(true);
    try {
      const address = email.trim();
      const { error } = await authClient.requestPasswordReset({
        email: address,
        redirectTo: withCallbackUrl("/auth/reset-password", callbackUrl),
      });
      if (error) throw new Error(error.message);
      setRequestedFor(address);
    } catch (error: unknown) {
      toast({
        title: "Could not request a reset link",
        description: error instanceof Error && error.message ? error.message : "Try again.",
        variant: "destructive",
      });
    } finally {
      setLoading(false);
    }
  };

  return (
    <>
      <h1 className="font-display text-[28px] font-semibold leading-[1.1] tracking-[-0.03em] sm:text-[32px]">
        {requestedFor ? "Check your email" : "Reset your password"}
      </h1>
      {requestedFor ? (
        <div role="status" className="mt-2 space-y-3 text-sm leading-relaxed text-muted-foreground">
          <p>
            If <span className="break-words font-medium text-foreground">{requestedFor}</span> has an
            account here, we sent it a link to choose a new password. The link expires in 1 hour.
          </p>
          <p>Nothing after a few minutes? Check your spam folder, or ask the person who hosts this server to reset it.</p>
        </div>
      ) : (
        <>
          <p className="mt-2 text-sm text-muted-foreground">
            Enter your account email and we&apos;ll send you a link to choose a new password.
          </p>
          <form method="post" onSubmit={requestReset} className="mt-6 space-y-4 sm:mt-8">
            <div className="space-y-1.5">
              <Label htmlFor="email">Email</Label>
              <Input
                id="email"
                type="email"
                inputMode="email"
                autoComplete="email"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                enterKeyHint="send"
                className="h-11 text-base sm:text-sm"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                placeholder="name@example.com"
                required
              />
            </div>
            <Button type="submit" size="lg" className="mt-1 h-11 w-full" disabled={loading}>
              {loading && <Loader2 className="animate-spin" />}
              Send reset link
            </Button>
          </form>
        </>
      )}
      <p className="mt-7 text-[13.5px] text-muted-foreground">
        <Link href={withCallbackUrl("/auth/login", callbackUrl)} className="font-medium text-brand transition-colors hover:text-foreground">
          Back to sign in
        </Link>
      </p>
    </>
  );
}
