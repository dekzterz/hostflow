import "server-only";

/** "Contact the admin": opens a chat with the property's LINE Official Account. Hidden when the account isn't set. */
export function ContactAdmin({ lang }: { lang: "th" | "en" }) {
  const id = (process.env.LINE_OA_BASIC_ID ?? "").trim();
  if (!/^@[A-Za-z0-9._-]{2,40}$/.test(id)) return null;
  return (
    <a href={`https://line.me/R/ti/p/${encodeURIComponent(id)}`} target="_blank" rel="noopener noreferrer" data-contact-admin
      className="btn w-full gap-2">
      {lang === "en" ? "Contact the admin (LINE)" : "ติดต่อผู้ดูแล (LINE)"}
    </a>
  );
}
