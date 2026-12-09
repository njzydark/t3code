import { createFileRoute } from "@tanstack/react-router";

import { BotsSettingsPanel } from "../components/bots/BotsSettingsPanel";

function SettingsBotsRoute() {
  return <BotsSettingsPanel />;
}

export const Route = createFileRoute("/_chat/settings/bots")({
  component: SettingsBotsRoute,
});
