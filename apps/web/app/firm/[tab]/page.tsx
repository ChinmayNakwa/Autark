import { notFound } from "next/navigation";
import { FIRM_TAB_NAMES, isFirmTab } from "@/components/firm/tabs";
import { FirmView } from "@/components/firm/firm-view";

export const generateStaticParams = () => FIRM_TAB_NAMES.map((tab) => ({ tab }));

export default async function FirmTabPage({ params }: { params: Promise<{ tab: string }> }) {
  const { tab } = await params;
  if (!isFirmTab(tab)) notFound();
  return <FirmView tab={tab} />;
}
