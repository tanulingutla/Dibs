/**
 * Real product screenshots for the sign-in page, taken from design mode (`npm -w app run design`).
 * Usage: node scripts/product-shots.mjs   (writes app/public/product/radar-{light,dark}.png)
 */
import puppeteer from "puppeteer-core";
import { mkdirSync, existsSync } from "node:fs";

const BASE = process.env.DESIGN_URL ?? "http://localhost:5174";
const chrome = ["C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe"].find(existsSync);
mkdirSync("app/public/product", { recursive: true });
const browser = await puppeteer.launch({ executablePath: chrome, headless: true });
try {
  for (const scheme of ["light", "dark"]) {
    const page = await browser.newPage();
    await page.setViewport({ width: 1180, height: 760, deviceScaleFactor: 1.5 });
    await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: scheme }]);
    await page.goto(`${BASE}/?tab=radar`, { waitUntil: "networkidle0" });
    await new Promise((r) => setTimeout(r, 500));
    const why = await page.$(".fit__why");
    if (why) await why.click();
    await new Promise((r) => setTimeout(r, 200));
    await page.screenshot({ path: `app/public/product/radar-${scheme}.png`, clip: { x: 0, y: 0, width: 1180, height: 760 } });
    await page.close();
  }
} finally {
  await browser.close();
}
console.log("ok");
