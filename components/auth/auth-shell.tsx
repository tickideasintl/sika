import Link from "next/link";
import { SikaLogo } from "@/components/sika-logo";
import { ThemeToggle } from "@/components/ui/theme-toggle";

export function AuthShell({ children }: { children: React.ReactNode }) {
  return (
    <main className="grid min-h-[100dvh] bg-background lg:grid-cols-2">
      <div className="flex items-start justify-center px-5 py-8 sm:items-center sm:px-10 sm:py-12">
        <div className="w-full max-w-[360px]">
          <div className="mb-8 flex items-center justify-between sm:mb-11">
            <Link href="/" className="inline-flex">
              <SikaLogo />
            </Link>
            <ThemeToggle />
          </div>
          {children}
        </div>
      </div>

      {/* Supporting panel. Hidden on small screens so the form is the entire page on mobile. */}
      <div className="hidden flex-col justify-end bg-hero p-14 lg:flex">
        <p className="max-w-[16ch] font-display text-[34px] font-semibold leading-[1.15] tracking-[-0.03em] text-hero-ink">
          Three years of records you can still sit down and read.
        </p>
        <p className="mt-6 max-w-[40ch] text-sm text-hero-muted">
          Sika is Twi for money. It stays on your server, and it stays legible.
        </p>
      </div>
    </main>
  );
}
