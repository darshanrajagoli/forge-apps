import eslint from "@eslint/js";
import globals from "globals";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["**/dist/**", "**/build/**", "node_modules/**"] },
  eslint.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["**/*.{js,ts}"],
    languageOptions: { globals: { ...globals.node, ...globals.es2022 } },
    rules: {
      "no-restricted-globals": ["error", { name: "Date", message: "Use the injected Clock outside core-common/clock.ts" }],
      "no-restricted-imports": ["error", { paths: [{ name: "@forge/llm", message: "Forge LLM is excluded by the $0 budget" }] }],
      "@typescript-eslint/no-explicit-any": "error"
    }
  },
  { files: ["packages/core-common/src/clock.ts"], rules: { "no-restricted-globals": "off" } }
);
