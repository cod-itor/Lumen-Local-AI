import { notFound } from "next/navigation";
import { PagesCheck } from "./check-client";

/** Developer check for the Pages editor (ticket s0-frontend-editor). Development builds only. */
export default function PagesCheckPage() {
  if (process.env.NODE_ENV !== "development") notFound();
  return <PagesCheck />;
}
