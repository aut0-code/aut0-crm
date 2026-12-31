import type { MessageSchema } from "./types";

const en = {
  clear: "Clear %{smart_count}",
  clear_label: "Clear %{smart_count} filter |||| Clear %{smart_count} filters",
  remove_filter: "Remove filter %{name}",
  search: "Search",
  no_results: "No results",
} as const;

const fr = {
  clear: "Effacer %{smart_count}",
  clear_label:
    "Effacer %{smart_count} filtre |||| Effacer %{smart_count} filtres",
  remove_filter: "Retirer le filtre %{name}",
  search: "Rechercher",
  no_results: "Aucun résultat",
} satisfies MessageSchema<typeof en>;

export const sideSectionMessages = { en, fr };
