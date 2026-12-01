import { redirect } from "next/navigation";

/** Settings is a dialog over the app now: an old link or bookmark opens the app with Settings open. */
export default function SettingsPage() {
  redirect("/chat?settings=menu");
}
