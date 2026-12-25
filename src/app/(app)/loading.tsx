/** Shown at once when a menu is tapped, while the page's data is on its way. */
export default function Loading() {
  return (
    <div role="status" aria-label="กำลังโหลด · Loading" data-loading className="animate-pulse space-y-4 motion-reduce:animate-none">
      <div className="h-8 w-48 rounded-lg bg-soft" />
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {[0, 1, 2, 3].map((i) => <div key={i} className="h-24 rounded-2xl border border-line bg-panel" />)}
      </div>
      <div className="h-64 rounded-2xl border border-line bg-panel" />
    </div>
  );
}
