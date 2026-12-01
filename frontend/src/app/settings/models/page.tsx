import { redirect } from "next/navigation";

/** Settings → Models → Manage, now inside the Settings dialog (old links, ./setup.sh texts and notices land here). */
export default function ModelsPage() {
  redirect("/chat?settings=manage-models");
}
