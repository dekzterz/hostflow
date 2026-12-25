/** Menus show a loading outline first (src/app/(app)/loading.tsx). Like a person, wait until it is gone before reading the page. */
export function settle(page) {
  const done = () => page.waitForFunction(() => !document.querySelector("[data-loading]"), null, { timeout: 15000 });
  for (const name of ["goto", "waitForURL", "reload"]) {
    const original = page[name].bind(page);
    page[name] = async (...args) => { const r = await original(...args); await done(); return r; };
  }
  return page;
}
