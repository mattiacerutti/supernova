import {defineConfig} from "eslint/config";
import {dirname} from "node:path";
import {fileURLToPath} from "node:url";
import tseslint from "typescript-eslint";
import {sharedConfig} from "../../eslint.shared.mjs";

const tsconfigRootDir = dirname(fileURLToPath(import.meta.url));

export default defineConfig(
  {ignores: ["**/node_modules", "**/dist"]},
  {
    files: ["**/*.ts"],
    extends: [tseslint.configs.recommended],
    languageOptions: {
      parserOptions: {
        tsconfigRootDir,
      },
    },
  },
  ...sharedConfig(),
  // A schema reaches a sibling by its file: the alias only exports the folder's barrel, which re-exports this file.
  {
    files: ["src/services/*/{schemas,procedures}/*.ts"],
    rules: {
      "supernova/no-relative-imports": "off",
      "no-restricted-imports": ["error", {patterns: [{group: ["../*"], message: "Import another folder through `@supernova/contracts/...`."}]}],
    },
  },
  {
    files: ["src/services/*/{schemas,procedures}/index.ts"],
    rules: {"supernova/no-barrels": "off"},
  },
  {
    files: ["src/**/*.ts"],
    rules: {
      "@typescript-eslint/no-restricted-imports": [
        "error",
        {
          patterns: [
            {group: ["node:*"], message: "Contracts are environment-neutral: no Node APIs."},
            {
              group: ["@earendil-works/pi-ai", "@earendil-works/pi-ai/*", "@earendil-works/pi-durable", "@earendil-works/pi-durable/*"],
              allowTypeImports: true,
              message: "Contracts import pi-ai and pi-durable types only: `import type`.",
            },
          ],
        },
      ],
    },
  }
);
