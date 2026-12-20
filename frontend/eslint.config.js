import js from "@eslint/js";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["dist", "node_modules"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  reactHooks.configs.flat.recommended,
  {
    languageOptions: { globals: globals.browser },
    rules: {
      // 1つの関数の分かれ道の数。超えたら、判断・計算・表示を別の関数に分ける
      complexity: ["error", 10],
      // 送られた文字を HTML として動かさない（XSS を防ぐ）
      "no-restricted-syntax": [
        "error",
        {
          selector: "JSXAttribute[name.name='dangerouslySetInnerHTML']",
          message:
            "dangerouslySetInnerHTML は使わない（送られた文字が HTML として動く）",
        },
      ],
    },
  },
);
