// Conventions every workspace shares, as lint rules whose messages name the fix. Each concept is its own rule, so one
// block never overrides another's options, and an exception disables exactly one rule and says why.
import eslintComments from "@eslint-community/eslint-plugin-eslint-comments";
import checkFile from "eslint-plugin-check-file";
import sonarjs from "eslint-plugin-sonarjs";

/** A rule reporting every node matching one of its selectors with that selector's message. */
function restrict(description, selectors) {
  return {
    meta: {type: "problem", docs: {description}, schema: []},
    create(context) {
      return Object.fromEntries(Object.entries(selectors).map(([selector, message]) => [selector, (node) => context.report({node, message})]));
    },
  };
}

const importSource = (pattern) => ["ImportDeclaration", "ExportNamedDeclaration", "ExportAllDeclaration"].map((type) => `${type}[source.value=${pattern}]`).join(", ");

// Type, spacing and radius utilities with an arbitrary px/rem value: `text-[10px]`, `p-[1.3rem]`, `rounded-[13px]`.
const ARBITRARY_SIZE = String.raw`/(^|[\s:])-?(text|p[xytblrse]?|m[xytblrse]?|gap(-[xy])?|space-[xy]|rounded(-[a-z]+)?)-\[[0-9.]+(px|rem)\]/`;
const ARBITRARY_SIZE_MESSAGE = "Use Tailwind's scale (`text-xs`, `p-2`, `rounded-full`) instead of an arbitrary px/rem size, or add a theme token.";

const rules = {
  "no-relative-imports": restrict("Imports go through aliases", {
    [importSource(String.raw`/^\.\.?\//`)]: "Import through a path alias (`@/...`, `@tests/...`, `@supernova/<package>/...`), not a relative path.",
  }),
  "no-ts-extensions": restrict("Imports omit extensions", {
    [importSource(String.raw`/\.tsx?$/`)]: "Drop the `.ts`/`.tsx` extension from the import.",
  }),
  "no-barrels": restrict("No barrel files", {
    ExportAllDeclaration: "Import from the module that defines it. Only contracts' `schemas/index.ts` and `procedures/index.ts` re-export.",
  }),
  "test-fakes": restrict("The model is the only fake", {
    "CallExpression[callee.object.name='vi'][callee.property.name=/^(fn|mock|doMock)$/]":
      "The model is the only fake: run the real server host with `createPiTestRuntime` and pi-ai's faux provider. `vi.spyOn` on a real object may hold a step open or inject a failure.",
    "TSAsExpression > ObjectExpression.expression[properties.length=0]":
      "Do not cast `{}` into a dependency: construct the real object, or narrow the dependency's type with `Pick`.",
  }),
  "react-components": restrict("Component shape", {
    "FunctionDeclaration[id.name=/^[A-Z]/] > ObjectPattern.params:first-child": "Take `props: XProps` and destructure inside the body: `const {a, b} = props;`.",
    "FunctionDeclaration[id.name=/^[A-Z]/] > Identifier.params:first-child > TSTypeAnnotation > TSTypeLiteral":
      "Declare `interface XProps` with `readonly` fields above the component instead of an inline props type.",
    "ConditionalExpression[consequent.type=/^JSX/][alternate.type='Literal'][alternate.raw='null']": "Write `condition && <X />` instead of `condition ? <X /> : null`.",
    "Property[key.name='queryKey'] > ArrayExpression.value": "Build query keys with the feature's `xKeys` (`api/query-keys.ts`), never a literal array.",
  }),
  "readonly-props": restrict("Props and hook options are readonly", {
    "TSInterfaceDeclaration[id.name=/(Props|Options)$/] > TSInterfaceBody > TSPropertySignature[readonly!=true]": "Mark props and hook options `readonly`.",
  }),
  "manual-memo": restrict("React Compiler memoizes", {
    "CallExpression[callee.name=/^use(Memo|Callback)$/]":
      "React Compiler memoizes this file. Drop the hook, or keep it with `// eslint-disable-next-line supernova/manual-memo -- <why the compiler's output is not enough>`.",
  }),
  "tailwind-scale": restrict(
    "Tailwind's scale, not arbitrary sizes",
    Object.fromEntries(["Literal[value", "TemplateElement[value.raw"].map((target) => [`${target}=${ARBITRARY_SIZE}]`, ARBITRARY_SIZE_MESSAGE]))
  ),
};

export const supernova = {rules};

/** The rules every package applies to its TypeScript; `src` is the code that ships. */
export function sharedConfig({src = ["src/**/*.{ts,tsx}"]} = {}) {
  return [
    {
      files: ["**/*.{ts,tsx}"],
      plugins: {supernova, sonarjs, "check-file": checkFile, "@eslint-community/eslint-comments": eslintComments},
      rules: {
        "supernova/no-relative-imports": "error",
        "supernova/no-ts-extensions": "error",
        "supernova/no-barrels": "error",
        "sonarjs/no-commented-code": "error",
        "@eslint-community/eslint-comments/require-description": ["error", {ignore: ["eslint-enable"]}],
        "check-file/filename-naming-convention": ["error", {"**/*.{ts,tsx}": "KEBAB_CASE"}, {ignoreMiddleExtensions: true}],
        "check-file/folder-naming-convention": ["error", {"src/**/": "KEBAB_CASE", "tests/**/": "KEBAB_CASE", "scripts/**/": "KEBAB_CASE"}],
        "check-file/filename-blocklist": [
          "error",
          {"**/*-{utils,helpers,manager,service}.{ts,tsx}": "<domain-noun>.ts", "**/{utils,helpers,shared}/**/*.{ts,tsx}": "<domain-folder>/<file>.ts"},
          {errorMessage: "`{{ target }}`: a path names its domain, not its kind. Name the file or folder for what it holds."},
        ],
      },
    },
    {
      files: src,
      rules: {"no-console": ["error", {allow: ["info", "warn", "error"]}]},
    },
  ].filter((config) => config.files.length > 0);
}
