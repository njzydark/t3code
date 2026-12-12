import { useAtomValue } from "@effect/atom-react";
import { useGT } from "gt-react-native";
import { useEffect, useRef, useState } from "react";
import { useNavigation, useNavigationState } from "@react-navigation/native";
import { BackHandler, Keyboard, type TextInputInstance } from "react-native";

import { AppBar } from "../../../components/ui/AppBar";
import { useWorkspaceConnectionState } from "../../../state/workspace";
import { mobileWorkspaceModeAtom } from "../../../state/bots";
import { useBotHomeActions } from "../../bots/useBotHomeActions";
import { useHardwareKeyboardCommand } from "../../keyboard/hardwareKeyboardCommands";
import { WorkspaceBrandTitle } from "./WorkspaceBrandTitle";
import { useWorkspaceTabControls, useWorkspaceTabsSelector } from "./WorkspaceTabsContext";
import { useThreadSearchHistory } from "../../home/useThreadSearchHistory";
import {
  workspaceListFilterIcon,
  type WorkspaceListHeaderProps,
} from "./WorkspaceListHeader.types";

export function WorkspaceListHeader(props: WorkspaceListHeaderProps) {
  const gt = useGT();
  const workspaceMode = useAtomValue(mobileWorkspaceModeAtom);
  const botHome = useBotHomeActions(workspaceMode === "bot");
  const navigation = useNavigation();
  const workspace = useWorkspaceTabControls();
  const threadsSelected = useWorkspaceTabsSelector((state) => state.selectedTab === "threads");
  const isTabActive = workspace?.isTabActive;
  const homeFocused = useNavigationState((state) => state.routes[state.index]?.name === "Home");
  const listFocused = homeFocused && (workspace === null || threadsSelected === true);
  const connectionState = useWorkspaceConnectionState();
  const { search, sidebar } = props;
  const onSearchQueryChange = search.onChangeText;
  const searchInputRef = useRef<TextInputInstance>(null);
  const searchHistory = useThreadSearchHistory(
    (query) => {
      onSearchQueryChange(query);
      searchInputRef.current?.focus();
    },
    () => onSearchQueryChange(""),
  );
  const [searchOpen, setSearchOpen] = useState(false);
  const searching = searchOpen || search.value.length > 0;
  const openSearch = () => {
    sidebar?.onRequestVisibility();
    setSearchOpen(true);
    return true;
  };
  useHardwareKeyboardCommand("focusSearch", openSearch);

  const closeSearch = () => {
    searchHistory.remember(search.value);
    onSearchQueryChange("");
    setSearchOpen(false);
    Keyboard.dismiss();
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to BackHandler while searching to close search on Android back
  useEffect(() => {
    if (!searching || !listFocused) return;
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      // Frozen Home screens can keep effects alive after a detail route opens.
      const state = navigation.getState();
      if (
        !state ||
        state.routes[state.index]?.name !== "Home" ||
        isTabActive?.("threads") === false
      )
        return false;
      if (Keyboard.isVisible()) Keyboard.dismiss();
      else closeSearch();
      return true;
    });
    return () => subscription.remove();
  }, [closeSearch, searching, listFocused, navigation, isTabActive]);

  return (
    <>
      <AppBar
        title={botHome ? gt`T3 Bot` : "T3 Code"}
        titleContent={
          <WorkspaceBrandTitle
            accessibilityLabel={props.accessibilityLabel}
            onOpenEnvironments={props.onOpenEnvironments}
          />
        }
        search={{
          inputRef: searchInputRef,
          value: search.value,
          onChangeText: onSearchQueryChange,
          placeholder: search.placeholder,
          accessibilityLabel: botHome ? search.placeholder : search.accessibilityLabel,
          active: searching,
          onOpen: openSearch,
          onClose: closeSearch,
          onSubmit: () => searchHistory.remember(search.value),
          onClear: () => searchHistory.remember(search.value),
        }}
        menus={
          botHome
            ? [botHome.menu]
            : connectionState.hasConnections
              ? [
                  {
                    title: gt`Filter threads`,
                    icon: workspaceListFilterIcon(props.filter.customized),
                    items: [
                      ...props.filter.items,
                      ...(searchHistory.menu
                        ? [
                            {
                              id: "search-history",
                              title: searchHistory.menu.title,
                              items: searchHistory.menu.items,
                            },
                          ]
                        : []),
                    ],
                  },
                ]
              : undefined
        }
      />
      {botHome?.sheet}
    </>
  );
}
