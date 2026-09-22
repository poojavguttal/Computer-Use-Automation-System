import { readFileSync } from "node:fs";
import { CapabilitySchema } from "./src/artifact/schema.js";
import { replay } from "./src/replay/engine.js";

const artifact = CapabilitySchema.parse(JSON.parse(readFileSync("artifacts/register-customer.v1.json", "utf-8")));

const result = await replay(artifact, {
  firstName: "Manual", lastName: "Test", street: "1 Test Way", city: "Testville",
  state: "TX", zipCode: "75001", phoneNumber: "555-000-1111",
  username: "manualtest" + Date.now(),
  ssn: "000-00-0000", password: "ManualTest123!", repeatedPassword: "ManualTest123!",
}, { headless: false, maxRetries: 1 });

console.log("\nFINAL RESULT:", JSON.stringify(result, null, 2));
