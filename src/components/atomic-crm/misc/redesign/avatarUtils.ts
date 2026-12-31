const AVATAR_COLOR_COUNT = 5;

const LOOKED_UP_IMAGE =
  /^(https?:)?\/\/([^/]+\.)?(gravatar\.com|favicon\.show)(\/|$)|\/favicon\.ico($|[?#])/i;

// Returned by public.get_avatar_for_email on any error.
const LOOKUP_FAILED = "ERROR";

export const getAvatarInitials = (name: string): string =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => [...word][0].toUpperCase())
    .join("");

export const getAvatarColorIndex = (fullName: string): number =>
  fullName
    .split("")
    .reduce((sum, character) => sum + character.charCodeAt(0), 0) %
  AVATAR_COLOR_COUNT;

/** False for a blank value and for the lookup results stored when a record is saved. */
export const isUploadedImageSrc = (
  src: string | null | undefined,
): src is string => {
  const value = src?.trim();
  return !!value && value !== LOOKUP_FAILED && !LOOKED_UP_IMAGE.test(value);
};
