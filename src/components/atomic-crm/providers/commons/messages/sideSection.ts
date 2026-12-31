import type { MessageSchema } from "./types";

const en = {
  clear: "Clear %{smart_count}",
  clear_label: "Clear %{smart_count} filter |||| Clear %{smart_count} filters",
} as const;

const fr = {
  clear: "Effacer %{smart_count}",
  clear_label:
    "Effacer %{smart_count} filtre |||| Effacer %{smart_count} filtres",
} satisfies MessageSchema<typeof en>;

export const sideSectionMessages = { en, fr };
