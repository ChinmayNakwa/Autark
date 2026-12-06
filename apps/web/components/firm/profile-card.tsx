"use client";

import Link from "next/link";
import { type FormEvent, useState } from "react";
import { toast } from "sonner";
import useSWR, { mutate as globalMutate } from "swr";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { fetcher, saveFirmProfile } from "@/lib/api";
import type { FirmProfile } from "@/lib/types";

const handleOf = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 24);

/** Lets the owner publish a read-only page for their firm, so buyers can see its record before they hire it. */
export function ProfileCard({ address }: { address: string }) {
  const { data, mutate } = useSWR<{ profile: FirmProfile | null }>(["/registry/mine/profile", address], ([url]: [string]) => fetcher(url) as Promise<{ profile: FirmProfile | null }>);
  const [name, setName] = useState<string | null>(null);
  const [slug, setSlug] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const saved = data?.profile ?? null;
  const shownName = name ?? saved?.name ?? "";
  const shownSlug = slug ?? saved?.slug ?? handleOf(shownName);

  async function save(isPublic: boolean, e?: FormEvent) {
    e?.preventDefault();
    setBusy(true);
    try {
      await saveFirmProfile({ slug: shownSlug, name: shownName, isPublic });
      await mutate();
      void globalMutate(["/registry/mine/ens", address]);
      setName(null);
      setSlug(null);
      toast.success(isPublic ? "Your firm's page is public" : "Your firm's page is private");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="mt-8">
      <h2 className="mb-3 text-xs uppercase tracking-widest text-muted-foreground">Your public page</h2>
      <form onSubmit={(e) => save(saved?.isPublic ?? false, e)} className="rounded-xl border border-border bg-card/40 px-4 py-4 text-sm">
        <p>
          Let buyers see your firm before they hire it. A public page shows your firm&apos;s name, your live agents, their checks and your sales record. It never shows your wallet,
          balance, limits or savings. It is private until you switch it on.
        </p>
        <div className="mt-3 flex flex-wrap items-end gap-3">
          <div className="text-xs text-muted-foreground">
            <label htmlFor="profile-name">Firm name</label>
            <Input id="profile-name" className="mt-1 w-56" maxLength={40} value={shownName} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="text-xs text-muted-foreground">
            <label htmlFor="profile-slug">Address</label>
            <Input id="profile-slug" className="mt-1 w-44 font-mono" maxLength={24} value={shownSlug} onChange={(e) => setSlug(handleOf(e.target.value))} />
          </div>
          <Button size="sm" variant="outline" type="submit" disabled={busy || !shownName || shownSlug.length < 3}>
            Save
          </Button>
          <Button size="sm" type="button" disabled={busy || !shownName || shownSlug.length < 3} onClick={() => save(!saved?.isPublic)}>
            {saved?.isPublic ? "Make private" : "Make public"}
          </Button>
        </div>
        {saved?.isPublic ? (
          <p className="mt-3 text-xs text-muted-foreground">
            Live at{" "}
            <Link href={`/firms/${saved.slug}`} className="text-primary underline-offset-4 hover:underline">
              /firms/{saved.slug}
            </Link>
          </p>
        ) : null}
      </form>
    </section>
  );
}
