import { redirect } from "next/navigation";

/** The room overview is now part of the room board (/monthly): one page for every room. Old links keep working. */
export default async function Rooms({ searchParams }: PageProps<"/rooms">) {
  const sp = await searchParams;
  const k = sp.f === "daily" ? "daily" : sp.f === "storage" ? "storage" : "";
  redirect(k ? `/monthly?k=${k}` : "/monthly");
}
