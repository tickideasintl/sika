"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { authClient } from "@/lib/auth-client";
import { withCallbackUrl } from "@/lib/auth-redirect";
import { useToast } from "@/hooks/use-toast";

export function ResetPasswordForm({ token, callbackUrl }: { token: string; callbackUrl: string }) {
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const router = useRouter();
  const { toast } = useToast();

  const resetPassword = async (event: React.FormEvent) => {
    event.preventDefault();
    if (password !== confirmPassword) {
      toast({ title: "Passwords do not match", variant: "destructive" });
      return;
    }

    setLoading(true);
    try {
      const { error } = await authClient.resetPassword({ newPassword: password, token });
      if (error?.code === "INVALID_TOKEN") {
        router.replace(withCallbackUrl("/auth/reset-password", callbackUrl));
        return;
      }
      if (error) throw new Error(error.message);
      toast({ title: "Password changed", description: "Sign in with your new password." });
      router.replace(withCallbackUrl("/auth/login", callbackUrl));
      router.refresh();
    } catch (error: unknown) {
      toast({
        title: "Could not change your password",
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
        Choose a new password
      </h1>
      <p className="mt-2 text-sm text-muted-foreground">
        This signs you out on every device.
      </p>
      <form method="post" onSubmit={resetPassword} className="mt-6 space-y-4 sm:mt-8">
        <div className="space-y-1.5">
          <Label htmlFor="password">New password</Label>
          <Input
            id="password"
            type="password"
            autoComplete="new-password"
            enterKeyHint="next"
            className="h-11 text-base sm:text-sm"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            placeholder="At least 8 characters"
            minLength={8}
            maxLength={128}
            required
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="confirmPassword">Confirm new password</Label>
          <Input
            id="confirmPassword"
            type="password"
            autoComplete="new-password"
            enterKeyHint="done"
            className="h-11 text-base sm:text-sm"
            value={confirmPassword}
            onChange={(event) => setConfirmPassword(event.target.value)}
            placeholder="Repeat password"
            required
          />
        </div>
        <Button type="submit" size="lg" className="mt-1 h-11 w-full" disabled={loading}>
          {loading && <Loader2 className="animate-spin" />}
          Change password
        </Button>
      </form>
    </>
  );
}
