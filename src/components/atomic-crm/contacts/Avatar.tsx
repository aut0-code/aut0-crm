import {
  AvatarFallback,
  AvatarImage,
  Avatar as ShadcnAvatar,
} from "@/components/ui/avatar";
import { useRecordContext } from "ra-core";
import type { ComponentProps, ReactNode } from "react";

import {
  getAvatarColorIndex,
  getAvatarInitials,
  isUploadedImageSrc,
} from "../misc/redesign/avatarUtils";
import type { Contact } from "../types";

const LETTERS_RATIO = 0.36;

type PersonRecord = Pick<Contact, "first_name" | "last_name" | "avatar">;

export const Avatar = (props: {
  record?: PersonRecord;
  width?: number;
  height?: number;
  title?: string;
  /** Fills the circle of a contact without a name. Without it, that contact has no avatar. */
  fallback?: ReactNode;
}) => {
  const record = useRecordContext<PersonRecord>(props);
  const src = record?.avatar?.src;
  const name = [record?.first_name, record?.last_name]
    .filter(Boolean)
    .join(" ");
  // If we come from company page, the record is defined (to pass the company as a prop),
  // but neither of those fields are and this lead to an error when creating contact.
  if (!isUploadedImageSrc(src) && !name && !props.fallback) {
    return null;
  }

  return (
    <PersonAvatar
      name={name}
      src={src}
      size={props.width ?? props.height ?? 40}
      title={props.title}
      fallback={props.fallback}
    />
  );
};

export const PersonAvatar = ({
  name,
  src,
  size,
  fallback,
  ...props
}: {
  name: string;
  src?: string;
  size: number;
  fallback?: ReactNode;
} & Pick<ComponentProps<"span">, "title" | "aria-hidden">) => {
  const colorIndex = getAvatarColorIndex(name);

  return (
    <ShadcnAvatar
      className="font-semibold after:hidden"
      style={{ width: size, height: size }}
      {...props}
    >
      {isUploadedImageSrc(src) && <AvatarImage src={src} />}
      <AvatarFallback
        className="leading-[1.45]"
        style={{
          backgroundColor: `var(--avatar-${colorIndex}-bg)`,
          color: `var(--avatar-${colorIndex}-fg)`,
          fontSize: Math.round(size * LETTERS_RATIO),
        }}
      >
        {getAvatarInitials(name) || fallback}
      </AvatarFallback>
    </ShadcnAvatar>
  );
};
