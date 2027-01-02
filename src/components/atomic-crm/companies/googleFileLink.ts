const GOOGLE_FILE_ORIGINS = [
  "https://docs.google.com",
  "https://drive.google.com",
];

export const isGoogleFileLink = (url: string) =>
  URL.canParse(url) && GOOGLE_FILE_ORIGINS.includes(new URL(url).origin);
