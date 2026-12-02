import { Suspense } from "react";
import { PageSurface } from "@/components/pages/page-surface";

/** Page ids are only known at runtime, so this route renders on request. */
export const instant = false;

/** One page alone (FRONTEND.md §12.3). `?from={chatId}`: Back goes to that chat. */
export default function OnePage({ params, searchParams }: PageProps<"/pages/[id]">) {
  return (
    <Suspense fallback={null}>
      <OnePageBody params={params} searchParams={searchParams} />
    </Suspense>
  );
}

async function OnePageBody({
  params,
  searchParams,
}: {
  params: PageProps<"/pages/[id]">["params"];
  searchParams: PageProps<"/pages/[id]">["searchParams"];
}) {
  const { id } = await params;
  const { from } = await searchParams;
  const fromChat = typeof from === "string" && /^[0-9a-f-]{36}$/i.test(from) ? from : null;
  return <PageSurface key={id} pageId={id} fromChat={fromChat} />;
}
