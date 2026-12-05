import checkFile from "eslint-plugin-check-file";
import {defineConfig} from "eslint/config";
import {readdirSync} from "node:fs";
import {dirname} from "node:path";
import {fileURLToPath} from "node:url";
import tseslint from "typescript-eslint";

const tsconfigRootDir = dirname(fileURLToPath(import.meta.url));

const features = readdirSync(new URL("src/features", import.meta.url), {withFileTypes: true})
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name);

/** A feature reaches another only through its contract.ts, and the hosts only through theirs. */
const featureBoundaryRules = features.map((feature) => ({
  files: [`src/features/${feature}/**/*.ts`],
  rules: {
    "no-restricted-imports": [
      "error",
      {
        patterns: [
          {
            group: features
              .filter((other) => other !== feature)
              .flatMap((other) => [`@supernova/agent-runtime/features/${other}/*`, `!@supernova/agent-runtime/features/${other}/contract`]),
            message: "Features reach each other through contract.ts. Code without a feature's domain belongs in lib/.",
          },
          {
            group: ["@supernova/agent-runtime/hosts/*", "!@supernova/agent-runtime/hosts/contract", "@supernova/agent-runtime/migrations/*"],
            message: "Features reach the hosts only through hosts/contract.ts, and never the migrations.",
          },
        ],
      },
    ],
  },
}));

export default defineConfig(
  {ignores: ["**/node_modules", "**/dist"]},
  {
    files: ["**/*.ts"],
    extends: [tseslint.configs.recommended],
    plugins: {"check-file": checkFile},
    languageOptions: {
      parserOptions: {
        tsconfigRootDir,
      },
    },
    rules: {
      "check-file/filename-naming-convention": ["error", {"**/*.ts": "KEBAB_CASE"}, {ignoreMiddleExtensions: true}],
      "check-file/folder-naming-convention": ["error", {"src/**/": "KEBAB_CASE", "tests/**/": "KEBAB_CASE"}],
      // A class lists its fields; a constructor parameter never declares one.
      "@typescript-eslint/parameter-properties": "error",
    },
  },
  // Every source file lives in a layer; nothing is loose at the root but the package entry.
  {
    files: ["src/**/*.ts"],
    ignores: ["src/index.ts", "src/{hosts,migrations,features,lib}/**/*.ts"],
    rules: {"no-restricted-syntax": ["error", {selector: "Program", message: "Put this file in hosts/, migrations/, features/ or lib/."}]},
  },
  // hosts → migrations → features → lib: each layer imports only the ones after it.
  {
    files: ["src/migrations/**/*.ts"],
    rules: {
      "no-restricted-imports": ["error", {patterns: [{group: ["@supernova/agent-runtime/hosts/*"], message: "Migrations run before the hosts and do not know them."}]}],
    },
  },
  {
    files: ["src/lib/**/*.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["@supernova/agent-runtime/features/*", "@supernova/agent-runtime/hosts/*", "@supernova/agent-runtime/migrations/*"],
              message: "lib/ knows no feature's domain: it depends on nothing above it.",
            },
          ],
        },
      ],
    },
  },
  ...featureBoundaryRules
);
