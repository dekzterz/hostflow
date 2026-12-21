import { OverviewView } from "@/components/OverviewView";

/** First screen for everyone: ภาพรวม. The room board is its own menu (ห้องพักและผู้เช่า, /monthly). */
export default async function Home() {
  return <OverviewView />;
}
