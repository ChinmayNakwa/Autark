import Link from "next/link";
import { ArrowRightIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Hero } from "@/components/landing/hero";
import { X402Flow } from "@/components/landing/x402-flow";
import { LiveFeed } from "@/components/landing/live-feed";
import { Safety } from "@/components/landing/safety";
import { MetricsBand } from "@/components/landing/metrics-band";
import { Reveal } from "@/components/landing/reveal";

export default function Home() {
  return (
    <>
      <Hero />
      <X402Flow />
      <LiveFeed />
      <Safety />
      <MetricsBand />

      <section className="mx-auto w-full max-w-6xl px-4 pb-24">
        <Reveal>
          <div className="flex flex-col items-center gap-5 rounded-2xl bg-surface px-6 py-16 text-center">
            <span className="eyebrow">+ try it</span>
            <h2 className="text-3xl leading-[1.05] sm:text-[40px]">
              Every hire, <span className="tone-muted">on the books.</span>
            </h2>
            <p className="max-w-xl text-muted-foreground">
              Give Scout a task and a budget, watch it quote, hire and pay sellers, and follow every payment to HashScan.
            </p>
            <Button asChild size="lg">
              <Link href="/run">
                Run a task <ArrowRightIcon className="size-4" />
              </Link>
            </Button>
          </div>
        </Reveal>
      </section>
    </>
  );
}
