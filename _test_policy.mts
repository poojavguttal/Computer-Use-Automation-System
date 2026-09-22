import { checkPolicy, loadPolicy } from "./src/safety/policy.js";

const policy = loadPolicy();
console.log("Loaded policy:", policy);

console.log("\n--- Admin Page navigation (should BLOCK) ---");
console.log(checkPolicy(policy, { url: "https://parabank.parasoft.com/parabank/admin.htm", actionType: "navigate" }));

console.log("\n--- Normal page navigation (should ALLOW) ---");
console.log(checkPolicy(policy, { url: "https://parabank.parasoft.com/parabank/overview.htm", actionType: "navigate" }));

console.log("\n--- Off-allowlist domain (should BLOCK) ---");
console.log(checkPolicy(policy, { url: "https://evil.example.com/steal", actionType: "navigate" }));

console.log("\n--- Step declared riskLevel=confirm (should CONFIRM) ---");
console.log(
  checkPolicy(policy, {
    url: "https://parabank.parasoft.com/parabank/overview.htm",
    actionType: "click",
    declaredRiskLevel: "confirm",
  })
);

console.log("\n--- Step declared riskLevel=blocked (should BLOCK) ---");
console.log(
  checkPolicy(policy, {
    url: "https://parabank.parasoft.com/parabank/overview.htm",
    actionType: "click",
    declaredRiskLevel: "blocked",
  })
);
