// Jest running TypeScript as ES modules, compiled by swc (no type check).
// Run it through `npm test`: the script passes --experimental-vm-modules.
export default {
  rootDir: ".",
  testMatch: ["<rootDir>/**/*.test.ts"],
  extensionsToTreatAsEsm: [".ts"],
  transform: {
    "^.+\\.ts$": [
      "@swc/jest",
      {
        jsc: { parser: { syntax: "typescript" }, target: "es2022" },
        module: { type: "es6" },
      },
    ],
  },
};
