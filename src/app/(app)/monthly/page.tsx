import { RoomBoardView } from "@/components/RoomBoardView";

export default async function Monthly({ searchParams }: PageProps<"/monthly">) {
  return <RoomBoardView sp={await searchParams} base="/monthly" />;
}
