import { chromium } from "playwright";
import { executeAction } from "./src/agent/actions.js";
import { observe } from "./src/agent/perception.js";

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage();
await page.goto("https://parabank.parasoft.com/parabank/index.htm");
const observation = await observe(page);

const result = await executeAction(page, observation, "navigate", { url: "https://parabank.parasoft.com/parabank/admin.htm" });
console.log("Navigate-to-admin-page result:", result);
console.log("Page still on:", page.url());

await browser.close();
