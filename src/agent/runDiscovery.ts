import "dotenv/config";
import { recordCapability } from "../artifact/recorder.js";
import { discover } from "./discover.js";

const PARABANK_URL = "https://parabank.parasoft.com/parabank/index.htm";

const sharedParams = {
  firstName: "Jane",
  lastName: "Doe",
  street: "123 Main St",
  city: "Beverly Hills",
  state: "CA",
  zipCode: "90210",
  phoneNumber: "555-123-4567",
  username: `qatest${Date.now()}`,
};
const sharedSecrets = {
  ssn: "000-00-0000",
  password: "TestPass123!",
  repeatedPassword: "TestPass123!",
};

// --- Discovery run 1: Register Customer (standalone, reusable capability) ---
console.log("\n========== DISCOVERY RUN 1: Register Customer ==========");
const registerResult = await discover({
  goal:
    "Register a new ParaBank customer using the provided data and secrets. Registration logs " +
    "you in automatically. After registering, navigate to your Accounts Overview and extract " +
    "the checking account's account number as an output named 'checkingAccountNumber'.",
  startUrl: PARABANK_URL,
  llmProvider: "ollama",
  maxSteps: 30,
  headless: false,
  params: sharedParams,
  secrets: sharedSecrets,
});
console.log(JSON.stringify(registerResult, null, 2));

if (registerResult.status !== "finished") {
  throw new Error(`Register run did not finish: ${registerResult.status} - ${registerResult.summary}`);
}
recordCapability(registerResult.runId, {
  id: "register-customer",
  name: "Register Customer",
  description: "Registers a new ParaBank customer and returns the auto-created checking account number.",
  params: sharedParams,
});

const checkingAccountNumber = registerResult.outputs.checkingAccountNumber;
if (!checkingAccountNumber) {
  throw new Error("Register run did not extract checkingAccountNumber - cannot proceed.");
}

// --- Discovery run 2: Open New Account (existing customer, separate capability) ---
console.log("\n========== DISCOVERY RUN 2: Open New Account ==========");
const openAccountParams = { username: sharedParams.username, fromAccountId: checkingAccountNumber };
const openAccountResult = await discover({
  goal:
    "Log in to ParaBank with the provided username and password. Then open a new SAVINGS " +
    `account funded from the existing account identified by the fromAccountId parameter ` +
    "('" +
    checkingAccountNumber +
    "'). Reach the confirmation screen and extract the new account's account number as an " +
    "output named 'newAccountNumber'.",
  startUrl: PARABANK_URL,
  llmProvider: "ollama",
  maxSteps: 30,
  headless: false,
  params: openAccountParams,
  secrets: { password: sharedSecrets.password },
});
console.log(JSON.stringify(openAccountResult, null, 2));

if (openAccountResult.status === "finished") {
  recordCapability(openAccountResult.runId, {
    id: "open-new-account",
    name: "Open New Account",
    description:
      "Logs in as an existing ParaBank customer and opens a new savings account funded from a " +
      "specified existing account, returning the new account's number.",
    params: openAccountParams,
  });
}
