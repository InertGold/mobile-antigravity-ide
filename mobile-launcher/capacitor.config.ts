import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "io.github.inertgold.zerogravityide",
  appName: "Zero Gravity",
  webDir: "dist",
  backgroundColor: "#090d16",
  android: {
    backgroundColor: "#090d16",
  },
  plugins: {
    CapacitorHttp: {
      enabled: true,
    },
  },
};

export default config;
