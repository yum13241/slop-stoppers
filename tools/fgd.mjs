// npm run fgd: rewrites tools/trenchbroom/SlopStoppers/Actors.fgd from the DECORATE files.
// (npm run dev does this by itself whenever they change.)
import { runnerImport } from "vite";

const { module } = await runnerImport("./tools/make-fgd.ts", { configFile: false, logLevel: "error" });
const wrote = await module.writeActorsFgd(process.cwd());
console.log(wrote ? "wrote tools/trenchbroom/SlopStoppers/Actors.fgd" : "Actors.fgd is already up to date");
