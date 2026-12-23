import tseslint from "typescript-eslint";
export default [
  { ignores: ["**/dist/**", "**/node_modules/**", "artifacts/**", "**/coverage/**", "**/playwright-report/**", "**/test-results/**"] },
  { files: ["**/*.ts", "**/*.tsx"], languageOptions: { parser: tseslint.parser }, plugins: { "@typescript-eslint": tseslint.plugin }, rules: {
    "@typescript-eslint/no-explicit-any": "error",
    "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_", caughtErrorsIgnorePattern: "^_" }]
  } },
  { files: ["apps/web/src/**/*.{ts,tsx}"], rules: {
    "no-restricted-imports": ["error", { patterns: ["@krikbuzz/db*", "@krikbuzz/ai*", "**/apps/server/**", "**/packages/db/**", "**/packages/ai/**", "node:*"] }]
  } }
];
