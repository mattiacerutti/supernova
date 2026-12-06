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
  ...sharedConfig()
);
