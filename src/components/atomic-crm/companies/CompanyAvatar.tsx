import { useRecordContext } from "ra-core";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";

import {
  getAvatarInitials,
  isUploadedImageSrc,
} from "../misc/redesign/avatarUtils";
import type { Company } from "../types";

const LETTERS_RATIO = 0.34;

export const CompanyAvatar = (props: {
  record?: Company;
  width?: number;
  height?: number;
}) => {
  const { width = 40 } = props;
  const record = useRecordContext<Company>(props);
  if (!record) return null;

  const src = record.logo?.src;

  return (
    <Avatar
      className="rounded-lg border border-border bg-panel font-semibold after:hidden"
      style={{ width, height: width }}
    >
      {isUploadedImageSrc(src) && (
        <AvatarImage
          src={src}
          alt={record.name}
          className="rounded-[7px] object-contain"
        />
      )}
      <AvatarFallback
        className="leading-[1.45]"
        style={{
          backgroundColor: "transparent",
          color: "var(--foreground)",
          fontSize: Math.round(width * LETTERS_RATIO),
        }}
      >
        {getAvatarInitials(record.name ?? "")}
      </AvatarFallback>
    </Avatar>
  );
};
