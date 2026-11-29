import { defineConfig } from "tsup";

export default defineConfig({
  // leak-sim has no dependencies: a separate entry lets the web app use it without loading the crypto
  entry: ["src/index.ts", "src/leak-sim.ts"],
  format: ["esm", "cjs"],
  dts: true,
  sourcemap: true,
  clean: true,
  target: "es2022",
});
