import type { CapacitorConfig } from "@capacitor/cli";
const config: CapacitorConfig = {
  appId: "com.kentbag.ekip",
  appName: "KentBağ Ekip",
  webDir: "dist",
  server: { androidScheme: "https" },
  android: { allowMixedContent: false, backgroundColor: "#183f96" },
};
export default config;
