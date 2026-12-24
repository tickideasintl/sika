"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Eye, EyeOff, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { authClient } from "@/lib/auth-client";
import { withCallbackUrl } from "@/lib/auth-redirect";
import { useToast } from "@/hooks/use-toast";

export function LoginForm({
  callbackUrl = "/dashboard",
  canEmailReset,
}: {
  callbackUrl?: string;
  canEmailReset: boolean;
}) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const router = useRouter();
  const { toast } = useToast();

  const handleLogin = async (event: React.FormEvent) => {
    event.preventDefault();
    setLoading(true);

    try {
      const { error } = await authClient.signIn.email({ email: email.trim(), password });
      if (error) throw new Error(error.message);

      router.push(callbackUrl);
      router.refresh();
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : "Failed to log in";
      toast({ title: "Error", description: message, variant: "destructive" });
    } finally {
      setLoading(false);
    }
  };

  return (
    <>
      <h1 className="font-display text-[28px] font-semibold leading-[1.1] tracking-[-0.03em] sm:text-[32px]">
        Sign in
      </h1>
      <p className="mt-2 text-sm text-muted-foreground">
        Access your personal and business books.
      </p>

      <form method="post" onSubmit={handleLogin} className="mt-6 space-y-4 sm:mt-8">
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
            enterKeyHint="next"
            className="h-11 text-base sm:text-sm"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            placeholder="name@example.com"
            required
          />
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="password">Password</Label>
          <div className="relative">
            <Input
              id="password"
              type={showPassword ? "text" : "password"}
              autoComplete="current-password"
              enterKeyHint="done"
              className="h-11 pr-11 text-base sm:text-sm"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              placeholder="••••••••"
              required
            />
            <button
              type="button"
              onClick={() => setShowPassword((prev) => !prev)}
              aria-label={showPassword ? "Hide password" : "Show password"}
              aria-pressed={showPassword}
              className="absolute right-1 top-1/2 flex size-9 -translate-y-1/2 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {showPassword ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
            </button>
          </div>
        </div>

        <Button
          type="submit"
          size="lg"
          className="mt-1 h-11 w-full"
          disabled={loading}
        >
          {loading && <Loader2 className="animate-spin" />}
          Sign in
        </Button>
      </form>

      {canEmailReset ? (
        <p className="mt-5 text-[13.5px]">
          <Link
            href={withCallbackUrl("/auth/forgot-password", callbackUrl)}
            className="font-medium text-brand transition-colors hover:text-foreground"
          >
            Forgot your password?
          </Link>
        </p>
      ) : (
        <div className="mt-5 space-y-1.5 text-[13.5px] leading-relaxed text-muted-foreground">
          <p>
            <span className="font-medium text-foreground">Forgot your password?</span>{" "}
            This server can&apos;t send email, so ask the person who hosts it to reset your password.
          </p>
          <p>
            If that&apos;s you, follow{" "}
            <a
              href="https://github.com/tickideasintl/sika/blob/main/docs/SETUP.md#reset-a-forgotten-password"
              target="_blank"
              rel="noreferrer"
              className="font-medium text-brand transition-colors hover:text-foreground"
            >
              the reset steps
            </a>
            .
          </p>
        </div>
      )}
    </>
  );
}
