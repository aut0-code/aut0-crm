const SYNTHETIC_EMAIL_PATTERN = /^[^\s@,]+@example\.invalid$/i;

export const isSyntheticEmail = (email: string): boolean =>
  SYNTHETIC_EMAIL_PATTERN.test(email);
