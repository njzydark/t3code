import * as NodeModule from "node:module";

// expo-device-hub 0.26.1 only searches avd/running. PICO publishes the same
// authenticated endpoint in a sibling directory. Extend the search roots
// so serve-emu still checks live PIDs, serials and ports on every connection.
NodeModule.registerHooks?.({
  load(url, context, nextLoad) {
    const result = nextLoad(url, context);
    if (!url.endsWith("/expo-device-hub/vendor/serve-emu/dist/emulator-grpc.js")) return result;

    const source = result.source.toString();
    if (source.includes("pico_running")) return result;
    return {
      ...result,
      source:
        source +
        `
import { join as joinAvdPath } from "node:path";
if (typeof discoveryDirs === "function") {
  const androidDirs = discoveryDirs;
  discoveryDirs = () => {
    const dirs = androidDirs();
    return dirs.concat(dirs.map(dir => joinAvdPath(dir, "..", "pico_running")));
  };
}

// PICO's Vulkan compositor returns black frames for resized readbacks.
// Only in-band streams can change dimensions after buffer allocation.
if (typeof EmulatorGrpcClient === "function") {
  const AndroidClient = EmulatorGrpcClient;
  EmulatorGrpcClient = class extends AndroidClient {
    constructor(endpoint, ...args) {
      super(endpoint, ...args);
      if (/^PICO Emulator(?: |$)/i.test(endpoint.avdName)) {
        this.streamScreenshot = (format, ...rest) =>
          super.streamScreenshot(format.transport ? format : { ...format, width: 0, height: 0 }, ...rest);
      }
    }
  };
}
`,
    };
  },
});
