// Packs the built site (dist/) and the APK download page into Vercel's Build Output format.
import { cp, mkdir, rm, stat, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

const out = new URL("../.vercel/output/", import.meta.url);
await rm(out, { recursive: true, force: true });
await mkdir(new URL("static/indir/", out), { recursive: true });
await cp(new URL("../dist/", import.meta.url), new URL("static/", out), { recursive: true });

const artifacts = new URL("../../artifacts/", import.meta.url);
async function version(app) {
  const manifest = new URL(`../../${app}/package.json`, import.meta.url);
  return JSON.parse(await readFile(manifest, "utf8")).version;
}
const apps = [
  { file: `KentBag-Vatandas-${await version("citizen")}.apk`, title: "KentBağ Vatandaş", who: "Sorun bildir, mahallendeki çalışmaları takip et." },
  { file: `KentBag-Ekip-${await version("crew")}.apk`, title: "KentBağ Ekip", who: "Atanan görevleri gör, sahadan ilerlemeyi paylaş." },
];
await cp(new URL("../../shared/ui/kent.svg", import.meta.url), new URL("static/indir/oltu.svg", out));
const rows = [];
for (const a of apps) {
  const bytes = await readFile(new URL(a.file, artifacts));
  await cp(new URL(a.file, artifacts), new URL(`static/indir/${a.file}`, out));
  const sha = createHash("sha256").update(bytes).digest("hex");
  const mb = ((await stat(new URL(a.file, artifacts))).size / 1048576).toFixed(1);
  rows.push(`<section><h2>${a.title}</h2><p>${a.who}</p><a class="dl" href="/indir/${a.file}" download>Android için indir ↓</a><small>Sürüm ${a.file.match(/([0-9.]+)\.apk$/)[1]} · ${mb} MB</small><details><summary>SHA-256</summary><code>${sha}</code></details></section>`);
}
await writeFile(
  new URL("static/indir/index.html", out),
  `<!doctype html><html lang="tr"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>KentBağ · Android uygulamaları</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#f6f8fc;color:#12264c;font:16px/1.55 system-ui,sans-serif}
main{max-width:880px;margin:auto;padding:clamp(16px,5vw,48px);display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px}
header{grid-column:1/-1;border-radius:24px;padding:28px 25px clamp(96px,20vw,200px);background:#d6edff url(/indir/oltu.svg) center bottom/100% auto no-repeat}
h1{font-size:clamp(25px,5vw,40px);margin:4px 0;line-height:1.1}section{border:1px solid #dfe6f1;background:white;border-radius:20px;padding:22px;min-width:0}
h2{font-size:21px;margin:0}p{color:#526582}.dl{display:block;padding:12px 15px;text-align:center;background:#2356d9;color:white;border-radius:12px;text-decoration:none;font-weight:700}
section:nth-of-type(2) .dl{background:#14294e}small{display:block;color:#526582;margin:10px 0}details{font-size:13px}code{overflow-wrap:anywhere}footer{grid-column:1/-1;color:#526582;font-size:14px}
@media(max-width:590px){main{grid-template-columns:1fr}}
</style><main><header><strong>KentBağ · Oltu</strong><h1>Android uygulamaları</h1></header>${rows.join("")}<footer>Bu test paketlerini kurarken telefonun bu kaynaktan yükleme izni isteyebilir. <a href="/">Kurum paneline git</a></footer></main></html>`,
);
await writeFile(
  new URL("config.json", out),
  JSON.stringify({ version: 3, routes: [{ src: "/indir/?$", dest: "/indir/index.html" }, { handle: "filesystem" }, { src: "/(.*)", dest: "/index.html" }] }, null, 2),
);
console.log("Prepared .vercel/output with", apps.length, "APK(s)");
