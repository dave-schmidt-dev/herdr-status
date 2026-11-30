import js from "@eslint/js";

export default [
  { ignores: ["spikes/**", "node_modules/**", ".logs/**"] },
  js.configs.recommended,
  {
    files: ["**/*.js", "**/*.mjs"],
    languageOptions: { ecmaVersion: "latest", sourceType: "module", globals: { console: "readonly" } },
    rules: { "no-unused-vars": "error", "no-undef": "error" },
  },
];
