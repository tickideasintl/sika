import type { Metadata, Viewport } from "next";
import { Bricolage_Grotesque, Geist } from "next/font/google";
import { connection } from "next/server";
import "./globals.css";
import { Toaster } from "@/components/ui/toaster";
import { ThemeProvider } from "@/components/theme-provider";
import { ServiceWorkerRegistration } from "@/components/pwa/service-worker-registration";
import { DEFAULT_PUBLIC_URL, getPublicUrl } from "@/lib/public-url";

// Geist carries every UI string; Bricolage Grotesque is the display face, used
// only for figures and headings. Both are self-hosted by next/font — globals.css
// maps them into --font-sans and --font-display. Change a family here and
// nowhere else.
const geist = Geist({
  subsets: ["latin"],
  weight: ["400", "500", "600"],
  variable: "--font-geist",
});

const bricolage = Bricolage_Grotesque({
  subsets: ["latin"],
  weight: ["400", "500", "600"],
  variable: "--font-bricolage",
});

const metadata: Metadata = {
  title: {
    default: "Sika - Smart Personal Finance Manager",
    template: "%s | Sika"
  },
  description:
    "Track expenditures, manage church givings, and gain financial insights with AI-powered receipt scanning. Simple, secure, and smart finance management.",
  keywords: [
    "personal finance",
    "budget tracking",
    "expense tracker",
    "church giving",
    "tithe tracking",
    "receipt scanner",
    "AI finance",
    "money management",
    "financial insights"
  ],
  authors: [{ name: "Sika" }],
  creator: "Sika",
  publisher: "Sika",
  manifest: "/manifest.json",
  openGraph: {
    type: "website",
    locale: "en_US",
    url: "/",
    title: "Sika - Smart Personal Finance Manager",
    description:
      "Track expenditures, manage church givings, and gain financial insights with AI-powered receipt scanning.",
    siteName: "Sika",
    images: [
      {
        url: "/og-image.png",
        width: 1200,
        height: 630,
        alt: "Sika - Personal Finance Manager"
      }
    ]
  },
  twitter: {
    card: "summary_large_image",
    title: "Sika - Smart Personal Finance Manager",
    description:
      "Track expenditures, manage church givings, and gain financial insights with AI-powered receipt scanning.",
    images: ["/og-image.png"]
  },
  robots: {
    index: true,
    follow: true,
    googleBot: {
      index: true,
      follow: true,
      'max-video-preview': -1,
      'max-image-preview': 'large',
      'max-snippet': -1,
    },
  },
  icons: {
    icon: [
      { url: "/favicon.ico" },
      { url: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { url: "/icon-512.png", sizes: "512x512", type: "image/png" }
    ],
    apple: [
      { url: "/apple-touch-icon.png", sizes: "180x180", type: "image/png" }
    ]
  },
  verification: {
    // Add these when you have them
    // google: 'your-google-verification-code',
    // yandex: 'your-yandex-verification-code',
  }
};

export async function generateMetadata(): Promise<Metadata> {
  await connection();
  return { ...metadata, metadataBase: new URL(getPublicUrl() ?? DEFAULT_PUBLIC_URL) };
}

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  // No maximumScale: capping it blocks pinch zoom, which fails WCAG 1.4.4.
  themeColor: "#0B0B0D",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      className={`${geist.variable} ${bricolage.variable}`}
      suppressHydrationWarning
    >
      <body className="font-sans antialiased">
        {/* Dark is the redesign's native theme — the palette was tuned on the
            near-black canvas first and light mode derived from it. */}
        <ThemeProvider
          attribute="class"
          defaultTheme="dark"
          enableSystem
          disableTransitionOnChange
        >
          {children}
          <Toaster />
          <ServiceWorkerRegistration />
        </ThemeProvider>
      </body>
    </html>
  );
}
