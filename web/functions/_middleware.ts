// Morning Hockey has moved into xHockey: every address redirects there (301), to the matching page where one exists.
const TO = "https://xhockey-app.pages.dev";
const MAP: [RegExp, string][] = [
  [/^\/ottelut\/(\d+)/, "/games/$1"],
  [/^\/pelaajat\/(\d+)/, "/player/$1"],
  [/^\/joukkueet\/([A-Za-z]{3})/, "/team/$1"],
  [/^\/(tilastot|pisteporssi)\/?$/, "/stats/players"],
  [/^\/maalivahtiporssi\/?$/, "/stats/goalies"],
  [/^\/suomiporssi\/?$/, "/country"],
  [/^\/(ennusteet|playoffit|sarjataulukko)\/?$/, "/forecasts"],
  [/^\/arkisto/, "/games/archive"],
  [/^\/(primetime|bingo)\/?$/, "/games/$1"],
  [/^\/suosikit\/?$/, "/favorites"],
];

export const onRequest: PagesFunction = async ({ request }) => {
  const url = new URL(request.url);
  const hit = MAP.find(([re]) => re.test(url.pathname));
  const path = hit ? url.pathname.match(hit[0])![0].replace(hit[0], hit[1]) : "/";
  return Response.redirect(TO + path + (hit ? url.search : ""), 301);
};
