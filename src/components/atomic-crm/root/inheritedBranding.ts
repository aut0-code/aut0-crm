import type { ConfigurationContextValue } from "./ConfigurationContext";
import { defaultConfiguration } from "./defaultConfiguration";

// Browsers and saved workspace settings hold a full copy of the defaults they
// were created with, so the brand they inherited outlives a change of defaults.
const INHERITED_TITLE = "Atomic CRM";
// Production builds inlined the logos, so the stored value is the artwork itself.
const INHERITED_LOGO =
  /^data:image\/svg\+xml,.*(M67\.9739%2068\.5032C74\.278%20288\.546|M14\.5%2010\.5v12M14\.5%2016\.5a4\.25)/;

/** Replace only the stock title and logos; customized values are kept. */
export const replaceInheritedBranding = (
  config: ConfigurationContextValue,
): ConfigurationContextValue => ({
  ...config,
  title:
    config.title === INHERITED_TITLE
      ? defaultConfiguration.title
      : config.title,
  darkModeLogo: INHERITED_LOGO.test(config.darkModeLogo)
    ? defaultConfiguration.darkModeLogo
    : config.darkModeLogo,
  lightModeLogo: INHERITED_LOGO.test(config.lightModeLogo)
    ? defaultConfiguration.lightModeLogo
    : config.lightModeLogo,
});
