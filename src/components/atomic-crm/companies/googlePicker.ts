import { config } from "../root/config";

const PICKER_SCRIPT_URL = "https://apis.google.com/js/api.js";

export type PickedFile = { id: string; name: string };
export type PickerConfig = { apiKey: string; projectNumber: string };

type DocsView = { setIncludeFolders: (isIncluded: boolean) => DocsView };
type Picker = { setVisible: (isVisible: boolean) => void; dispose: () => void };
type PickerResponse = { action: string; docs?: PickedFile[] };
type PickerBuilder = {
  addView: (view: DocsView) => PickerBuilder;
  setOAuthToken: (token: string) => PickerBuilder;
  setDeveloperKey: (key: string) => PickerBuilder;
  setAppId: (projectNumber: string) => PickerBuilder;
  setLocale: (locale: string) => PickerBuilder;
  setCallback: (callback: (response: PickerResponse) => void) => PickerBuilder;
  build: () => Picker;
};
type GooglePicker = {
  Action: Record<"PICKED" | "CANCEL" | "ERROR", string>;
  DocsView: new () => DocsView;
  PickerBuilder: new () => PickerBuilder;
};

declare global {
  interface Window {
    gapi?: {
      load: (
        library: "picker",
        options: { callback: () => void; onerror: () => void },
      ) => void;
    };
    google?: { picker?: GooglePicker };
  }
}

export const getPickerConfig = (): PickerConfig | null => {
  const { googlePickerApiKey, googleCloudProjectNumber } = config;
  return googlePickerApiKey && googleCloudProjectNumber
    ? { apiKey: googlePickerApiKey, projectNumber: googleCloudProjectNumber }
    : null;
};

const addPickerScript = () =>
  new Promise<void>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = PICKER_SCRIPT_URL;
    script.onload = () => resolve();
    script.onerror = () => {
      script.remove();
      reject(new Error("The Google picker script could not be loaded"));
    };
    document.head.append(script);
  });

/** Loads Google's code, so call it only once the person asks for the picker. */
export const loadGooglePicker = async (): Promise<GooglePicker> => {
  if (!window.gapi) await addPickerScript();
  await new Promise<void>((resolve, reject) => {
    if (!window.gapi) throw new Error("The Google picker script is missing");
    window.gapi.load("picker", {
      callback: resolve,
      onerror: () => reject(new Error("The Google picker could not be loaded")),
    });
  });
  if (!window.google?.picker) throw new Error("The Google picker is missing");
  return window.google.picker;
};

/** Resolves with null when the person closes the picker or the signal aborts. */
export const openGooglePicker = (
  { Action, DocsView, PickerBuilder }: GooglePicker,
  {
    apiKey,
    projectNumber,
    accessToken,
    locale,
    signal,
  }: PickerConfig & {
    accessToken: string;
    locale: string;
    signal: AbortSignal;
  },
): Promise<PickedFile | null> =>
  new Promise((resolve, reject) => {
    const picker = new PickerBuilder()
      .addView(new DocsView().setIncludeFolders(true))
      .setOAuthToken(accessToken)
      .setDeveloperKey(apiKey)
      // Without the project number, Google does not give the app access to the picked file.
      .setAppId(projectNumber)
      .setLocale(locale)
      .setCallback(({ action, docs }) => {
        if (signal.aborted) return;
        if (action === Action.PICKED) resolve(docs?.[0] ?? null);
        else if (action === Action.CANCEL) resolve(null);
        else if (action === Action.ERROR) {
          reject(new Error("The Google picker failed"));
        } else return;
        signal.removeEventListener("abort", close);
        picker.dispose();
      })
      .build();
    const close = () => {
      picker.setVisible(false);
      picker.dispose();
      resolve(null);
    };
    signal.addEventListener("abort", close);
    picker.setVisible(true);
  });
