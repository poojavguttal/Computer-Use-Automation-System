import { chromium } from "playwright";

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage();
await page.goto("https://parabank.parasoft.com/parabank/index.htm");
await page.fill('input[name="username"]', "mathew");
await page.fill('input[name="password"]', "pooja");
await page.click('input[value="Log In"]');
await page.waitForLoadState("networkidle");

console.log("URL:", page.url());
const bodyText = await page.locator("#rightPanel").innerText().catch(() => "(not found)");
console.log("rightPanel text:", bodyText.slice(0, 300));
const tableHtml = await page.locator("table").first().innerHTML().catch(() => "(no table)");
console.log("first table HTML:", tableHtml.slice(0, 800));

await browser.close();
