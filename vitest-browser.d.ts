declare module "vitest/internal/browser" {
  interface BrowserCommands {
    setTimezone(timezoneId: string): Promise<void>;
    requestCrm(
      userId: string,
      path: string,
      body: string | null,
    ): Promise<{ status: number; body: unknown }>;
    readSavedRows(query: string): Promise<unknown[]>;
    resetApprovals(): Promise<void>;
    restrictContact(contactId: number, reasonCode: string): Promise<void>;
    connectGoogleAccount(userId: string): Promise<string>;
    resetHeldReplies(
      replies: { sourceEventId: string; summary: string; subject?: string }[],
    ): Promise<void>;
    holdMeeting(summary: string): Promise<void>;
    resetCampaignSending(): Promise<void>;
  }
}
