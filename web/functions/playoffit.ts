// Old address of /ennusteet (renamed 2026-12-02), kept for bookmarks.
export const onRequestGet: PagesFunction = async (context) => Response.redirect(new URL("/ennusteet", context.request.url).href, 301);
