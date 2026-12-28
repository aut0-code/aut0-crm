import { User, Users } from "lucide-react";
import { useTranslate } from "ra-core";
import { Badge } from "@/components/ui/badge";

import type { ChannelScope } from "../providers/supabase/compose-draft";

const SCOPE_BADGES = {
  direct: { Icon: User, variant: "outline" },
  shared: { Icon: Users, variant: "secondary" },
} as const;

export const ChannelScopeBadge = ({ scope }: { scope: ChannelScope }) => {
  const translate = useTranslate();
  const { Icon, variant } = SCOPE_BADGES[scope];
  return (
    <Badge variant={variant}>
      <Icon aria-hidden />
      {translate(`resources.contacts.channels.scope.${scope}`)}
    </Badge>
  );
};
