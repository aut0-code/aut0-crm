import type { MessageSchema } from "./types";

const en = {
  nav: {
    label: "Main",
    today: "Today",
    approvals: "Approvals",
  },
  breadcrumb: "Breadcrumb",
  filters_applied: "%{smart_count} applied |||| %{smart_count} applied",
  role: {
    approver: "Approver",
    administrator: "Administrator",
    agent: "Agent",
    member: "Member",
  },
  more: "More",
  more_page: {
    follow_ups: "Follow-ups",
    follow_ups_count: "%{overdue} overdue, %{today} today",
    providers_count: "%{smart_count} provider |||| %{smart_count} providers",
    rcm_companies_count:
      "%{smart_count} RCM company |||| %{smart_count} RCM companies",
    deals_count: "%{smart_count} open",
    settings_hint: "Theme and preferences",
    sign_out: "Sign out",
    sign_out_hint: "End this session",
  },
  date: {
    today: "Today",
    yesterday: "Yesterday",
    yesterday_inline: "yesterday",
  },
} as const;

const fr = {
  nav: {
    label: "Principale",
    today: "Aujourd’hui",
    approvals: "Approbations",
  },
  breadcrumb: "Fil d’Ariane",
  filters_applied: "%{smart_count} appliqué |||| %{smart_count} appliqués",
  role: {
    approver: "Approbateur",
    administrator: "Administrateur",
    agent: "Agent",
    member: "Membre",
  },
  more: "Plus",
  more_page: {
    follow_ups: "Relances",
    follow_ups_count: "%{overdue} en retard, %{today} aujourd’hui",
    providers_count:
      "%{smart_count} prestataire de soins |||| %{smart_count} prestataires de soins",
    rcm_companies_count:
      "%{smart_count} société RCM |||| %{smart_count} sociétés RCM",
    deals_count: "%{smart_count} ouverte |||| %{smart_count} ouvertes",
    settings_hint: "Thème et préférences",
    sign_out: "Se déconnecter",
    sign_out_hint: "Terminer cette session",
  },
  date: {
    today: "Aujourd’hui",
    yesterday: "Hier",
    yesterday_inline: "hier",
  },
} satisfies MessageSchema<typeof en>;

export const layoutMessages = { en, fr };
