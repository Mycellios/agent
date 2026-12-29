import { BoatSandboxProvider } from "../boat-sandbox.js";
import { sandboxProviderOptionsFromEnv } from "../sandbox-provider-env.js";

const {
  boatApiKey: apiKey,
  boatApiUrl: apiUrl,
  boatBudgetPolicy: budgetPolicy,
} = sandboxProviderOptionsFromEnv();
if (!apiKey) {
  process.stderr.write("Set BOAT_API_KEY to the Boat key this deployment uses.\n");
  process.exit(1);
}

const provider = new BoatSandboxProvider({ apiKey, apiUrl, budgetPolicy });
const { name, built } = await provider.buildComputerSnapshot();
process.stdout.write(
  built ? `Built Boat snapshot ${name}.\n` : `Boat snapshot ${name} is already ready.\n`,
);
