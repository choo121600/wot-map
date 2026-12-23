// Renders the static build in Chromium and walks the main flows: node scripts/e2e.mjs [baseUrl]
// Needs a global playwright (npm i -g playwright) and the out/ directory served at baseUrl.
import { createRequire } from "node:module";
import { execSync } from "node:child_process";

const require = createRequire(import.meta.url);
const { chromium } = require(`${execSync("npm root -g").toString().trim()}/playwright`);

const base = process.argv[2] ?? "http://localhost:4377/wot-map";
const shots = new URL("./shots/", import.meta.url).pathname;
execSync(`mkdir -p ${shots}`);

// Uses the installed Chrome so the test does not depend on the global playwright's bundled browser revision
const browser = await chromium.launch({ channel: "chrome" });
const errors = [];
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
page.on("pageerror", (e) => errors.push(e.message));
// A keyserver miss is a 404 without CORS headers; the browser logs that, and the app handles it as not-found
page.on("console", (m) => m.type() === "error" && !/CORS policy|ERR_FAILED|status of 404/.test(m.text()) && errors.push(m.text()));

const check = (cond, msg) => {
  console.log(`${cond ? "ok  " : "FAIL"} ${msg}`);
  if (!cond) process.exitCode = 1;
};

// 1. landing
await page.goto(base);
await page.waitForTimeout(800);
await page.screenshot({ path: `${shots}landing.png` });
check(await page.getByRole("heading", { name: "Who vouches for this key?" }).isVisible(), "landing heading");

// 2. email search via the form
await page.getByLabel("Email, key ID or fingerprint").fill("choo121600@ubuntu.com");
await page.getByRole("button", { name: "Map it" }).click();
await page.waitForURL(/\?q=choo121600/);
await page.getByText(/Certified by \d+ keys/).waitFor({ timeout: 60000 });
await page.waitForFunction(() => !/loading \d/.test(document.body.innerText), null, { timeout: 90000 });
await page.waitForTimeout(3500);
await page.screenshot({ path: `${shots}map.png` });
const stats = await page.locator("text=/\\d+ keys · \\d+ certifications/").innerText();
console.log(`     stats: ${stats}`);
check(/^1[5-9] keys|^[2-9]\d keys/.test(stats), "root signers loaded");
check((await page.getByText("verified").count()) > 5, "certifications verified in browser");
const overlaps = () => page.locator("[data-overlaps]").getAttribute("data-overlaps");
check((await overlaps()) === "0", `no overlapping name cards (${await overlaps()})`);

// 3. select a signer from the panel, then expand it
// Opens the most recent signer in the panel list
const signer = page.getByRole("complementary").getByRole("listitem").getByRole("button").first();
const signerName = (await signer.locator("span span").first().innerText()).trim();
await signer.click();
await page.getByRole("heading", { name: signerName }).waitFor();
await page.waitForTimeout(1500);
await page.screenshot({ path: `${shots}selected.png` });
const expand = page.getByRole("button", { name: /Show its \d+ signers/ });
check(await expand.isVisible(), "expand button on signer");
await expand.click();
await page.waitForTimeout(6000);
const after = await page.locator("text=/\\d+ keys · \\d+ certifications/").innerText();
console.log(`     after expand: ${after}`);
await page.screenshot({ path: `${shots}expanded.png` });

// A dense map: 150 keys and thousands of certifications must still lay out without overlapping cards
await page.goto(`${base}?q=E90F0889545E78C82A9DE74EAF2283AA76E2AC7B`);
await page.getByText(/Certified by \d+ keys/).waitFor({ timeout: 90000 });
await page.waitForFunction(() => !/loading \d/.test(document.body.innerText), null, { timeout: 120000 });
await page.waitForFunction(() => document.querySelector("[data-overlaps]"), null, { timeout: 30000 });
await page.waitForTimeout(10000);
await page.screenshot({ path: `${shots}dense.png` });
check((await overlaps()) === "0", `dense map has no overlapping cards (${await overlaps()})`);
const spread = Number((await page.locator("[data-spread]").getAttribute("data-spread")).split(" ")[0]);
check(spread < 0.4, `dense map is not packed around the middle (inner share ${spread})`);

// Revocations: user IDs the owner retired are struck through, and certifications that no longer vouch are counted
check((await page.getByText(/no longer used · \d{4}-/).count()) > 0, "retired user IDs are marked");
check(/only on retired user IDs/.test(await page.getByText(/^Not drawn:/).innerText()), "certifications on retired user IDs are not drawn");

// A key its owner revoked as superseded
await page.goto(`${base}?q=EBFB1CA7434FC0E1`);
await page.getByText(/The owner revoked this key: replaced by a new key/).waitFor({ timeout: 90000 });
check(true, "revoked key shows the reason");

// 4. key-ID deep link, and an ambiguous / unknown query
await page.goto(`${base}?q=0xBE7A512CBC72067A`);
await page.getByRole("heading", { name: "Yeonguk Choo" }).waitFor({ timeout: 60000 });
check(true, "key ID deep link opens the map");

await page.goto(`${base}?q=nobody-here-${Date.now()}@example.invalid`);
// Next renders its own role=alert route announcer, so the message is matched by text
const notFound = page.getByText("No key on keyserver.ubuntu.com matches this search.");
await notFound.waitFor({ timeout: 60000 });
check(await notFound.isVisible(), "unknown email shows not-found");
await page.screenshot({ path: `${shots}not-found.png` });

// 5. narrow viewport
const mobile = await browser.newPage({ viewport: { width: 390, height: 844 } });
await mobile.goto(`${base}?q=choo121600@ubuntu.com`);
await mobile.getByText(/Certified by \d+ keys/).waitFor({ timeout: 60000 });
await mobile.waitForFunction(() => !/loading \d/.test(document.body.innerText), null, { timeout: 90000 });
await mobile.waitForTimeout(5000);
await mobile.screenshot({ path: `${shots}mobile.png`, fullPage: true });
const overflow = await mobile.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
check(!overflow, "no horizontal overflow at 390px");

check(errors.length === 0, `no page errors${errors.length ? `: ${errors.join(" | ")}` : ""}`);
await browser.close();
