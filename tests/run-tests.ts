import "./annotation.test";
import "./diff.test";
import "./nodeApi.test";
import { runTests } from "./test-harness";

async function main(): Promise<void> {
  await runTests();
}

void main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
