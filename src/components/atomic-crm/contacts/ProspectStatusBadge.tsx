import { Ban, CircleDashed, User, Users } from "lucide-react";
import { useTranslate } from "ra-core";
import { Badge } from "@/components/ui/badge";

import type { Contact } from "../types";

const STATUS_BADGES = {
  blocked: { Icon: Ban, variant: "destructive" },
  direct: { Icon: User, variant: "default" },
  shared: { Icon: Users, variant: "secondary" },
  none: { Icon: CircleDashed, variant: "outline" },
} as const;

export const ProspectStatusBadge = ({ contact }: { contact: Contact }) => {
  const translate = useTranslate();
  if (!contact.prospect) return null;

  const status = contact.prospect.channel_status;
  const { Icon, variant } = STATUS_BADGES[status];
  return (
    <Badge variant={variant}>
      <Icon aria-hidden />
      {translate(`resources.contacts.prospects.status.${status}`)}
    </Badge>
  );
};
