import type { Meta } from "@storybook/react-vite";
import {
  CoreAdminContext,
  memoryStore,
  RecordContextProvider,
  TestMemoryRouter,
} from "ra-core";
import { ThemeProvider } from "@/components/admin/theme-provider";
import { i18nProvider } from "../providers/commons/i18nProvider";
import { config } from "../root/config";
import { LoginPage } from "./LoginPage";

const INITIAL_VALUES = { email: "sam.rivera@example.com" };

const authProvider = {
  login: () => Promise.reject(new Error("Invalid login credentials")),
  logout: async () => undefined,
  checkAuth: async () => undefined,
  checkError: async () => undefined,
  getPermissions: async () => undefined,
};

const meta = {
  title: "Atomic CRM/Login/Login Page",
  beforeEach: () => {
    const { googleSignInDomain } = config;
    config.googleSignInDomain = "aut0.io";
    return () => {
      config.googleSignInDomain = googleSignInDomain;
    };
  },
} satisfies Meta;

export default meta;

export const WrongEmailOrPassword = () => (
  <TestMemoryRouter initialEntries={["/login"]}>
    <CoreAdminContext
      authProvider={authProvider}
      i18nProvider={i18nProvider}
      store={memoryStore()}
    >
      <ThemeProvider>
        <RecordContextProvider value={INITIAL_VALUES}>
          <LoginPage defaultSignInFailed />
        </RecordContextProvider>
      </ThemeProvider>
    </CoreAdminContext>
  </TestMemoryRouter>
);
