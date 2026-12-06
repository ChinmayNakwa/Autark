import { PublicFirmView } from "@/components/firm/public-firm";

export default async function FirmPublicPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  return <PublicFirmView slug={slug} />;
}
