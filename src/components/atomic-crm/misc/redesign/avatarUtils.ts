const AVATAR_COLOR_COUNT = 5;

const LOOKED_UP_IMAGE =
  /^(https?:)?\/\/([^/]+\.)?(gravatar\.com|favicon\.show)(\/|$)|\/favicon\.ico($|[?#])/i;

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

/** False for the gravatar and favicon URLs stored when a record is saved. */
export const isUploadedImageSrc = (
  src: string | null | undefined,
): src is string => !!src && !LOOKED_UP_IMAGE.test(src);
