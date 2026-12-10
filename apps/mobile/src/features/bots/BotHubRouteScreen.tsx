import { useNavigation } from "@react-navigation/native";
import { useGT } from "gt-react-native";

import { SettingsScreen } from "../settings/components/SettingsScreen";
import { openSettings } from "../settings/settings-navigation";
import { BotHomeView } from "./BotHomeView";

export function BotHubRouteScreen() {
  const gt = useGT();
  const navigation = useNavigation();

  return (
    <SettingsScreen
      title={gt`T3 Bot`}
      actions={[
        {
          accessibilityLabel: gt`Bots & channels settings`,
          icon: "gearshape",
          onPress: () => openSettings(navigation as never, "SettingsBots"),
        },
      ]}
    >
      <BotHomeView />
    </SettingsScreen>
  );
}
