import {defineConfig} from "eslint/config";
import {readdirSync} from "node:fs";
import {dirname} from "node:path";
import {fileURLToPath} from "node:url";
import tseslint from "typescript-eslint";
import {sharedConfig} from "../../eslint.shared.mjs";

const tsconfigRootDir = dirname(fileURLToPath(import.meta.url));
const migrationFolder = "[0-9][0-9][0-9]_+([a-z])*([a-z0-9])*(-+([a-z0-9]))";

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
            group: features.filter((other) => other !== feature).flatMap((other) => [`@supernova/engine/features/${other}/*`, `!@supernova/engine/features/${other}/contract`]),
            message: "Features reach each other through contract.ts. Code without a feature's domain belongs in lib/.",
          },
          {
            group: ["@supernova/engine/hosts/*", "!@supernova/engine/hosts/contract", "@supernova/engine/migrations/*"],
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
    languageOptions: {
      parserOptions: {
        tsconfigRootDir,
      },
    },
    rules: {
      // A class lists its fields; a constructor parameter never declares one.
      "@typescript-eslint/parameter-properties": "error",
    },
  },
  ...sharedConfig(),
  {files: ["tests/**/*.ts"], rules: {"supernova/test-fakes": "error"}},
  {
    files: ["src/**/*.ts"],
    rules: {
      "no-restricted-globals": ["error", {name: "Bun", message: "The server runs on Node: use Node's APIs."}],
    },
  },
  // A feature root holds only contract.ts, facet.ts and the fixed folders.
  {
    files: ["src/features/*/*.ts"],
    ignores: ["src/features/*/contract.ts", "src/features/*/facet.ts"],
    rules: {
      "no-restricted-syntax": ["error", {selector: "Program", message: "A feature root holds contract.ts, facet.ts, natives/, persistence/, lib/, operations/ and tools/ only."}],
    },
  },
  {
    files: ["src/features/*/*/**/*.ts"],
    ignores: ["src/features/*/{natives,persistence,lib,operations,tools}/**/*.ts"],
    rules: {"no-restricted-syntax": ["error", {selector: "Program", message: "A feature's folders are natives/, persistence/, lib/, operations/ and tools/ only."}]},
  },
  // Every source file lives in a layer; nothing is loose at the root but the package entry.
  {
    files: ["src/**/*.ts"],
    ignores: ["src/index.ts", "src/{hosts,migrations,features,lib}/**/*.ts"],
    rules: {"no-restricted-syntax": ["error", {selector: "Program", message: "Put this file in hosts/, migrations/, features/ or lib/."}]},
  },
  // The number orders migrations; the name after the underscore stays kebab-case.
  {
    files: ["src/migrations/*/*.ts", "tests/integration/migrations/*/*.ts"],
    rules: {"check-file/folder-naming-convention": ["error", {"src/migrations/*/": migrationFolder, "tests/integration/migrations/*/": migrationFolder}]},
  },
  // hosts → migrations → features → lib: each layer imports only the ones after it.
  {
    files: ["src/migrations/**/*.ts"],
    rules: {
      "no-restricted-imports": ["error", {patterns: [{group: ["@supernova/engine/hosts/*"], message: "Migrations run before the hosts and do not know them."}]}],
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
              group: ["@supernova/engine/features/*", "@supernova/engine/hosts/*", "@supernova/engine/migrations/*"],
              message: "lib/ knows no feature's domain: it depends on nothing above it.",
            },
          ],
        },
      ],
    },
  },
  ...featureBoundaryRules,
  // The typescript-eslint variant, so the layer and boundary blocks, which set `no-restricted-imports`, do not replace it.
  {
    files: ["src/**/*.ts"],
    ignores: ["src/features/extensions/**/*.ts"],
    rules: {
      "@typescript-eslint/no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["@earendil-works/pi-coding-agent", "@earendil-works/pi-coding-agent/*"],
              message: "Only features/extensions loads Pi's coding agent, until Chord plugins replace it.",
            },
            {group: ["bun", "bun:*"], message: "The server runs on Node: use Node's APIs."},
          ],
        },
      ],
    },
  }
);
