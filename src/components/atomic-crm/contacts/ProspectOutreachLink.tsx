import { Mail, Phone } from "lucide-react";
import { useTranslate } from "ra-core";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";

import type { Contact } from "../types";
import { toTelHref } from "./contactModel";

const OUTREACH_LINKS = {
  email: { Icon: Mail, toHref: (value: string) => `mailto:${value}` },
  phone: { Icon: Phone, toHref: toTelHref },
} as const;

export const ProspectOutreachLink = ({
  prospect,
  className,
}: {
  prospect: Contact["prospect"];
  className?: string;
}) => {
  const translate = useTranslate();
  if (!prospect?.outreach_channel) return null;

  const { kind, value } = prospect.outreach_channel;
  const { Icon, toHref } = OUTREACH_LINKS[kind];
  return (
    <a
      href={toHref(value)}
      title={value}
      className={cn(
        buttonVariants({ variant: "outline", size: "sm" }),
        className,
      )}
    >
      <Icon aria-hidden />
      {translate(
        kind === "email"
          ? "resources.contacts.prospects.email"
          : "resources.contacts.prospects.call",
      )}
    </a>
  );
};
