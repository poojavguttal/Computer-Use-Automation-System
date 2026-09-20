import { chromium } from "playwright";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export interface TestAccount {
  username: string;
  password: string;
  initialAccountId: string;
  registeredAt: string;
}

const STORE_PATH = "data/test-accounts.json";
const BASE_URL = "https://parabank.parasoft.com/parabank";

function loadStore(): TestAccount[] {
  if (!existsSync(STORE_PATH)) return [];
  return JSON.parse(readFileSync(STORE_PATH, "utf-8"));
}

function saveStore(accounts: TestAccount[]): void {
  mkdirSync(dirname(STORE_PATH), { recursive: true });
  writeFileSync(STORE_PATH, JSON.stringify(accounts, null, 2));
}

export function listTestAccounts(): TestAccount[] {
  return loadStore();
}

export async function registerTestAccount(
  opts: { headless?: boolean } = {}
): Promise<TestAccount> {
  const headless = opts.headless ?? false;
  const browser = await chromium.launch({ headless, slowMo: headless ? 0 : 200 });
  const page = await browser.newPage();

  const suffix = `${Date.now()}${Math.floor(Math.random() * 10000)}`;
  const username = `qatest${suffix}`;
  const password = `TestPass${suffix}!`;
  console.log("Attempting registration with username:", username);

  await page.goto(`${BASE_URL}/register.htm`);
  await page.fill('input[name="customer.firstName"]', "Test");
  await page.fill('input[name="customer.lastName"]', "User");
  await page.fill('input[name="customer.address.street"]', "123 Main St");
  await page.fill('input[name="customer.address.city"]', "Springfield");
  await page.fill('input[name="customer.address.state"]', "IL");
  await page.fill('input[name="customer.address.zipCode"]', "62701");
  const randomSsn = String(Math.floor(100000000 + Math.random() * 900000000));
  await page.fill('input[name="customer.phoneNumber"]', "5551234567");
  await page.fill('input[name="customer.ssn"]', randomSsn);
  await page.fill('input[name="customer.username"]', username);
  await page.fill('input[name="customer.password"]', password);
  await page.fill('input[name="repeatedPassword"]', password);
  await page.click('input[value="Register"]');
  await page.waitForLoadState("networkidle");

  const confirmationText = await page.locator("#rightPanel").innerText();
  if (!confirmationText.includes("created successfully")) {
    mkdirSync("data", { recursive: true });
    await page.screenshot({ path: "data/register-failure.png", fullPage: true });
    await browser.close();
    throw new Error(
      `Registration failed (screenshot: data/register-failure.png): ${confirmationText.slice(0, 300)}`
    );
  }

  await page.goto(`${BASE_URL}/overview.htm`);
  const initialAccountId = (await page.locator("#accountTable a").first().innerText()).trim();

  await browser.close();

  const account: TestAccount = {
    username,
    password,
    initialAccountId,
    registeredAt: new Date().toISOString(),
  };
  saveStore([...loadStore(), account]);

  return account;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const account = await registerTestAccount({ headless: false });
  console.log("Registered test account:", account);
}
