import { useGT } from "gt-react-native";

import { SettingsScreen } from "../settings/components/SettingsScreen";
import { BotHomeView } from "./BotHomeView";
import { useBotHomeActions } from "./useBotHomeActions";

export function BotHubRouteScreen() {
  const gt = useGT();
  const botHome = useBotHomeActions(true);

  return (
    <SettingsScreen title={gt`T3 Bot`} menus={botHome ? [botHome.menu] : undefined}>
      <BotHomeView />
      {botHome?.sheet}
    </SettingsScreen>
  );
}
