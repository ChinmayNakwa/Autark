import { Suspense } from "react";
import { PublicFirmView } from "@/components/firm/public-firm";

/** Handles are chosen by users, so they are only known per request: read them behind Suspense, not at build time. */
async function Firm({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  return <PublicFirmView slug={slug} />;
}

export default function FirmPublicPage({ params }: { params: Promise<{ slug: string }> }) {
  return (
    <Suspense fallback={<div className="mx-auto w-full max-w-6xl px-4 py-10 text-sm text-muted-foreground">Loading firm…</div>}>
      <Firm params={params} />
    </Suspense>
  );
}
