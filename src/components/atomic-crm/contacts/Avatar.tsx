import {
  AvatarFallback,
  AvatarImage,
  Avatar as ShadcnAvatar,
} from "@/components/ui/avatar";
import { useRecordContext } from "ra-core";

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
}) => {
  const record = useRecordContext<PersonRecord>(props);
  const src = record?.avatar?.src;
  const hasPhoto = isUploadedImageSrc(src);
  const name = [record?.first_name, record?.last_name]
    .filter(Boolean)
    .join(" ");
  // If we come from company page, the record is defined (to pass the company as a prop),
  // but neither of those fields are and this lead to an error when creating contact.
  if (!hasPhoto && !name) {
    return null;
  }

  const size = props.width ?? props.height ?? 40;
  const colorIndex = getAvatarColorIndex(name);

  return (
    <ShadcnAvatar
      className="font-semibold after:hidden"
      style={{ width: size, height: size }}
      title={props.title}
    >
      {hasPhoto && <AvatarImage src={src} />}
      <AvatarFallback
        className="leading-[1.45]"
        style={{
          backgroundColor: `var(--avatar-${colorIndex}-bg)`,
          color: `var(--avatar-${colorIndex}-fg)`,
          fontSize: Math.round(size * LETTERS_RATIO),
        }}
      >
        {getAvatarInitials(name)}
      </AvatarFallback>
    </ShadcnAvatar>
  );
};
