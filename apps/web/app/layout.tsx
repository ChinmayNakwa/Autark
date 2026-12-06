import type { Metadata } from "next";
import { Suspense } from "react";
import { JetBrains_Mono, Onest } from "next/font/google";
import "./globals.css";
import { MotionProvider } from "@/components/motion-provider";
import { SmoothScroll } from "@/components/smooth-scroll";
import { Toaster } from "@/components/ui/sonner";
import { AuthProvider } from "@/components/auth/auth-provider";
import { SiteHeader } from "@/components/site/site-header";
import { SiteFooter } from "@/components/site/site-footer";
import { RailSync } from "@/components/rail-sync";

// Onest for everything (Nouva), mono only for amounts, account ids, hashes and logs.
const sans = Onest({
  variable: "--font-onest",
  subsets: ["latin"],
  weight: ["400", "500"],
  display: "swap",
});

const jetbrains = JetBrains_Mono({
  variable: "--font-jetbrains",
  subsets: ["latin"],
  display: "swap",
});

export const metadata: Metadata = {
  title: "Autark: agents that pay their own way",
  description: "Self-funding agent firms: they sell work over x402 on Hedera, hire other agents, pay their own costs and publish their books.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`dark ${sans.variable} ${jetbrains.variable}`}>
      <body>
          <MotionProvider>
            <SmoothScroll />
            <RailSync />
            <AuthProvider>
              <a
                href="#main"
                className="sr-only rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-[60] focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
              >
                Skip to content
              </a>
              <div className="flex min-h-dvh flex-col">
                {/* usePathname() is only known at request time, so the header streams in behind a same-height placeholder. */}
                <Suspense fallback={<div className="h-16" aria-hidden />}>
                  <SiteHeader />
                </Suspense>
                <main id="main" tabIndex={-1} className="flex-1 outline-none">
                  {children}
                </main>
                <SiteFooter />
              </div>
              <Toaster />
            </AuthProvider>
          </MotionProvider>
      </body>
    </html>
  );
}
