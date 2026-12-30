import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "io.github.inertgold.zerogravityide",
  appName: "Zero Gravity",
  webDir: "dist",
  backgroundColor: "#0b101b",
  android: {
    backgroundColor: "#0b101b",
  },
  plugins: {
    CapacitorHttp: {
      enabled: true,
    },
  },
};

export default config;
