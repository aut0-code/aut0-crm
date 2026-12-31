import type { MessageSchema } from "./types";

const en = {
  nav: {
    label: "Main",
    today: "Today",
    approvals: "Approvals",
  },
  breadcrumb: "Breadcrumb",
  role: {
    approver: "Approver",
    administrator: "Administrator",
    agent: "Agent",
    member: "Member",
  },
  more: "More",
  date: {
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
  role: {
    approver: "Approbateur",
    administrator: "Administrateur",
    agent: "Agent",
    member: "Membre",
  },
  more: "Plus",
  date: {
    yesterday: "Hier",
    yesterday_inline: "hier",
  },
} satisfies MessageSchema<typeof en>;

export const layoutMessages = { en, fr };
