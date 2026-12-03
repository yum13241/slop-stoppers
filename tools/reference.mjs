// npm run reference: rewrites docs/decorate-reference.md from the code (see tools/make-reference.ts).
import { runnerImport } from "vite";

const { module } = await runnerImport("./tools/make-reference.ts", { configFile: false, logLevel: "error" });
const wrote = module.writeDecorateReference(process.cwd());
console.log(wrote ? `wrote ${module.REFERENCE_PATH}` : `${module.REFERENCE_PATH} is already up to date`);
