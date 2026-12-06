import js from "@eslint/js";
import globals from "globals";
import reactHooks from "eslint-plugin-react-hooks";
import reactRefresh from "eslint-plugin-react-refresh";
import tseslint from "typescript-eslint";
import {defineConfig, globalIgnores} from "eslint/config";
import {dirname} from "node:path";
import {fileURLToPath} from "node:url";
import {sharedConfig} from "../../eslint.shared.mjs";

const tsconfigRootDir = dirname(fileURLToPath(import.meta.url));

const features = ["command-palette", "projects", "sessions", "settings", "updates", "workspace"];

/** Everything in a feature except the folders other features may consume. */
const featurePrivateFolders = ["api", "hooks", "lib", "pages", "stores"];

/**
 * Cross-feature imports are limited to `components` and `types`; a feature that needs another
 * feature's data goes through a component that feature exports.
 */
const featureBoundaryRules = features.map((feature) => ({
  files: [`src/features/${feature}/**/*.{ts,tsx}`],
  rules: {
    "no-restricted-imports": [
      "error",
      {
        patterns: [
          {
            group: features.filter((other) => other !== feature).flatMap((other) => featurePrivateFolders.map((folder) => `@/features/${other}/${folder}/*`)),
            message: "Import another feature's components or types only; its stores, hooks, api, lib, and pages are private.",
          },
        ],
      },
    ],
  },
}));

export default defineConfig([
  globalIgnores(["dist", "tests/*/report", "tests/*/results"]),

  {
    files: ["**/*.{ts,tsx}"],

    extends: [js.configs.recommended, tseslint.configs.recommended, reactHooks.configs.flat["recommended-latest"], reactRefresh.configs.vite],

    languageOptions: {
      globals: globals.browser,
      parserOptions: {
        tsconfigRootDir,
      },
    },
  },

  ...sharedConfig(),

  {
    files: ["src/**/*.{ts,tsx}"],
    rules: {
      "supernova/react-components": "error",
      "supernova/readonly-props": "error",
      "supernova/manual-memo": "error",
      "supernova/tailwind-scale": "error",
      // The typescript-eslint variant, so the feature-boundary blocks below, which set `no-restricted-imports`, do not replace it.
      "@typescript-eslint/no-restricted-imports": [
        "error",
        {
          paths: [
            {
              name: "react",
              importNames: ["useEffect"],
              message: "Derive state, handle the event, use React Query, or `useMountEffect` from `@/hooks/use-mount-effect`; see .agents/skills/no-use-effect.",
            },
            {name: "react", importNames: ["forwardRef"], message: "React 19 passes `ref` as a prop; declare it in the props interface."},
            {name: "clsx", message: "Use `cn` from `@/lib/cn`, which also resolves conflicting Tailwind classes."},
            {name: "tailwind-merge", message: "Use `cn` from `@/lib/cn`."},
          ],
          patterns: [{group: ["node:*"], message: "The web client runs in a browser; reach the server's machine through a runtime service."}],
        },
      ],
      "no-restricted-syntax": [
        "error",
        {
          selector: "MemberExpression[object.name='React'][property.name=/^(useEffect|forwardRef)$/]",
          message: "See the `react` import restrictions: no direct `useEffect` or `forwardRef`.",
        },
      ],
    },
  },
  // The two files that wrap what the rules above forbid elsewhere.
  {files: ["src/hooks/use-mount-effect.ts", "src/lib/cn.ts"], rules: {"@typescript-eslint/no-restricted-imports": "off"}},

  // A feature has only the folders from a fixed list, and a store file is `x-store.ts` exporting `useXStore`.
  {
    files: ["src/features/*/**/*.{ts,tsx}"],
    ignores: ["src/features/*/{api,components,hooks,lib,pages,stores,types}/**"],
    rules: {"no-restricted-syntax": ["error", {selector: "Program", message: "A feature's files live in api/, components/, hooks/, lib/, pages/, stores/ or types/."}]},
  },
  {
    files: ["src/{features/*/,}stores/**/*.ts"],
    rules: {"check-file/filename-naming-convention": ["error", {"**/*.ts": "+([a-z0-9])*(-+([a-z0-9]))-store"}, {ignoreMiddleExtensions: true}]},
  },

  // Shared code never depends on a feature; composition happens in src/app.
  {
    files: ["src/{api,components,config,hooks,lib,stores}/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": ["error", {patterns: [{group: ["@/features/*"], message: "Shared code must not import from features; compose in src/app."}]}],
    },
  },

  ...featureBoundaryRules,

  // Node code run by Playwright, not the browser app: fixtures pass values through `use`, which is not React's hook,
  // and a fixture with no dependencies must still destructure an empty object for Playwright to read its signature.
  {
    files: ["tests/e2e/**/*.ts", "playwright*.config.ts"],
    languageOptions: {globals: globals.node},
    rules: {
      "no-empty-pattern": "off",
      "react-hooks/rules-of-hooks": "off",
    },
  },
]);
