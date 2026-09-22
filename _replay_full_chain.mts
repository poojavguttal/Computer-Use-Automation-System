import { readFileSync } from "node:fs";
import { CapabilitySchema } from "./src/artifact/schema.js";
import { replay } from "./src/replay/engine.js";

function loadArtifact(path: string) {
  return CapabilitySchema.parse(JSON.parse(readFileSync(path, "utf-8")));
}

const suffix = Date.now();
console.log("=== Replaying register-customer ===");
const registerResult = await replay(
  loadArtifact("artifacts/register-customer.v1.json"),
  {
    firstName: "Chain",
    lastName: "Test",
    street: "22 Pipeline Rd",
    city: "Deterministic",
    state: "CA",
    zipCode: "94000",
    phoneNumber: "555-444-7777",
    username: `chaintest${suffix}`,
    ssn: "000-00-0000",
    password: "ChainTest123!",
    repeatedPassword: "ChainTest123!",
  },
  { headless: false, maxRetries: 1 }
);
console.log(JSON.stringify(registerResult, null, 2));

if (registerResult.status !== "success") {
  console.log("\nregister-customer did not succeed - stopping chain here.");
  process.exit(1);
}

console.log("\n=== Replaying open-new-account ===");
const openResult = await replay(
  loadArtifact("artifacts/open-new-account.v1.json"),
  {
    username: `chaintest${suffix}`,
    password: "ChainTest123!",
    fromAccountId: registerResult.outputs.checkingAccountNumber,
  },
  { headless: false }
);
console.log(JSON.stringify(openResult, null, 2));
