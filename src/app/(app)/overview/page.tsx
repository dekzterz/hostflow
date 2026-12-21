import { redirect } from "next/navigation";

/** The overview now lives on the home page; old links and bookmarks still work. */
export default function OldOverview() {
  redirect("/");
}
