/**
 * Screenshot every screen at phone, tablet and laptop sizes from design mode (`npm -w app run design`).
 * Usage: node scripts/screens.mjs [outDir] [--only=tab1,tab2] [--sizes=phone,tablet,laptop]
 * Also reports horizontal overflow (any element wider than the viewport), which is the #1 mobile bug.
 */
import puppeteer from "puppeteer-core";
import { mkdirSync, existsSync } from "node:fs";
import { join } from "node:path";

const args = process.argv.slice(2);
const out = args.find((a) => !a.startsWith("--")) ?? "screens";
const only = (args.find((a) => a.startsWith("--only="))?.slice(7) ?? "").split(",").filter(Boolean);
const sizesArg = (args.find((a) => a.startsWith("--sizes="))?.slice(8) ?? "").split(",").filter(Boolean);
const BASE = process.env.DESIGN_URL ?? "http://localhost:5174";

const SIZES = {
  phone: { width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
  tablet: { width: 820, height: 1180, deviceScaleFactor: 1, isMobile: true, hasTouch: true },
  laptop: { width: 1440, height: 900, deviceScaleFactor: 1 },
};
const TABS = ["profile", "radar", "tracker", "autoapply", "resume", "vault", "insights", "ask", "settings"];

const chrome = ["C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe"].find(existsSync);
if (!chrome) throw new Error("Chrome not found");
mkdirSync(out, { recursive: true });

const browser = await puppeteer.launch({ executablePath: chrome, headless: true, args: ["--no-first-run", "--disable-extensions"] });
const report = [];
try {
  for (const [name, viewport] of Object.entries(SIZES)) {
    if (sizesArg.length && !sizesArg.includes(name)) continue;
    const page = await browser.newPage();
    await page.setViewport(viewport);
    page.on("pageerror", (e) => report.push(`[${name}] page error: ${e.message}`));
    for (const tab of TABS) {
      if (only.length && !only.includes(tab)) continue;
      await page.goto(`${BASE}/?tab=${tab}`, { waitUntil: "networkidle0", timeout: 60_000 });
      await new Promise((r) => setTimeout(r, 600));
      // Expand the first fit explanation on Radar so it's covered too.
      if (tab === "radar") {
        const why = await page.$(".fit__why");
        if (why) {
          await why.click();
          await new Promise((r) => setTimeout(r, 200));
        }
      }
      const overflow = await page.evaluate(() => {
        const vw = document.documentElement.clientWidth;
        const bad = [];
        for (const el of document.querySelectorAll("body *")) {
          const r = el.getBoundingClientRect();
          let p = el.parentElement;
          let scrolled = false;
          while (p && p !== document.body) {
            if (/(auto|scroll)/.test(getComputedStyle(p).overflowX)) { scrolled = true; break; }
            p = p.parentElement;
          }
          if (!scrolled && r.width > 0 && (r.right > vw + 1 || r.left < -1)) {
            const cls = typeof el.className === "string" ? el.className.split(" ")[0] : "";
            bad.push(`${el.tagName.toLowerCase()}${cls ? "." + cls : ""} (${Math.round(r.left)}..${Math.round(r.right)})`);
          }
        }
        return { pageWidth: document.documentElement.scrollWidth, vw, bad: [...new Set(bad)].slice(0, 8) };
      });
      if (overflow.pageWidth > overflow.vw || overflow.bad.length) report.push(`[${name}/${tab}] overflow: page ${overflow.pageWidth}px > ${overflow.vw}px; ${overflow.bad.join(", ")}`);
      await page.screenshot({ path: join(out, `${name}-${tab}.png`), fullPage: true });
    }
    await page.close();
  }
} finally {
  await browser.close();
}
console.log(report.length ? report.join("\n") : "No horizontal overflow on any screen.");
