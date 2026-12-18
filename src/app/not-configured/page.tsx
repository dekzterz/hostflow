export default function NotConfigured() {
  return (
    <main className="mx-auto max-w-md space-y-3 px-4 py-10">
      <h1 className="text-xl font-semibold">ยังไม่ได้เชื่อมฐานข้อมูล</h1>
      <p className="text-mute">
        แอปยังไม่รู้ว่าจะเชื่อมกับ Supabase โปรเจกต์ไหน ให้ตั้งค่า NEXT_PUBLIC_SUPABASE_URL และ
        NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ตามคู่มือ docs/INSTALL.md
      </p>
      <p className="text-mute text-sm">
        The app is not connected to a Supabase project yet. Set the two variables above (see docs/INSTALL.md).
      </p>
    </main>
  );
}
