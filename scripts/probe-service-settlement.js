import { loadLocalEnv } from "../src/config/testnet.js";
import { independentBuyerGate } from "../src/commerce/live-settlement.js";

const output = independentBuyerGate(loadLocalEnv());
console.log(
  JSON.stringify({ ...output, secret_values_logged: false }, null, 2),
);
process.exit(0);
