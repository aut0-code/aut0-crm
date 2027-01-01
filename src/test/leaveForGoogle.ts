import type { RenderResult } from "vitest-browser-react";

import { FAKE_SUPABASE_URL } from "./fakeSupabaseServer";

/** Presses the button, stops the browser from leaving, and returns where it was going. */
export const leaveForGoogle = async (
  screen: Pick<RenderResult, "getByRole">,
  button: string,
): Promise<URL> => {
  const { navigation } = window as unknown as { navigation: EventTarget };
  const request = new Promise<URL>((resolve) => {
    const follow = (event: Event) => {
      const { destination } = event as Event & { destination: { url: string } };
      const url = new URL(destination.url);
      if (url.origin !== FAKE_SUPABASE_URL) return;
      event.preventDefault();
      navigation.removeEventListener("navigate", follow);
      resolve(url);
    };
    navigation.addEventListener("navigate", follow);
  });
  await screen.getByRole("button", { name: button }).click();
  return request;
};
