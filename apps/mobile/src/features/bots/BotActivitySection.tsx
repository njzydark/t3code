import { LegendList } from "@legendapp/list/react-native";
import { BOT_RESULT_LABELS } from "@t3tools/client-runtime/state/bots";
import { msg, useGT, useMessages } from "gt-react-native";
import { useRef, useState } from "react";
import { View, type TextInputInstance } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { RowPressable } from "../../components/ui/RowPressable";
import { SearchField } from "../../components/ui/SearchField";
import { Sheet } from "../../components/ui/Sheet";
import { useRelativeTime } from "../../components/RelativeTime";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";

export type ActivityRow = {
  id: string;
  title: string;
  context?: string | null;
  updatedAt: string;
  current?: boolean;
  unread?: boolean;
  status?: string | undefined;
  approval?: boolean;
  needsInput?: boolean;
  onPress: () => void;
};

function activityStatus(
  row: ActivityRow,
  gt: ReturnType<typeof useGT>,
  m: ReturnType<typeof useMessages>,
) {
  const approval = row.approval || row.status === "approval";
  if (approval || row.needsInput || row.status === "input" || row.status === "request") {
    return {
      label: approval ? gt`Approval` : gt`Needs attention`,
      color: "text-warning-foreground",
    };
  }
  if (row.status === "failed") return { label: gt`Failed`, color: "text-danger-foreground" };
  if (row.status === "completed") {
    return row.unread
      ? {
          label: m(BOT_RESULT_LABELS.completed),
          color: "font-t3-medium text-adaptive-emerald-700-300",
        }
      : { label: m(msg("Completed")), color: "text-foreground-muted" };
  }
  if (row.status === "running") return { label: gt`Running`, color: "text-primary-text" };
  if (row.status === "cancelled" || row.status === "interrupted") {
    return {
      label: row.status === "cancelled" ? m(msg("Cancelled")) : m(msg("Interrupted")),
      color: "text-foreground-muted",
    };
  }
  return null;
}

export function BotActivitySection({
  title,
  rows,
  onCreate,
  creating,
}: {
  title: string;
  rows: ReadonlyArray<ActivityRow>;
  onCreate?: () => void;
  creating?: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const [browse, setBrowse] = useState(false);
  if (!rows.length && !onCreate) return null;
  const limit = 3;
  return (
    <View className="px-1">
      <View className="flex-row items-center justify-between">
        <Text textRole="headline" className="min-w-0 flex-1 font-t3-bold text-foreground">
          {title}
        </Text>
        {onCreate ? (
          <RowPressable
            accessibilityRole="button"
            className="size-[44px] items-center justify-center"
            accessibilityLabel={gt`New topic`}
            disabled={creating}
            onPress={onCreate}
          >
            <SymbolView name="plus" size={21} tintColorClassName="accent-foreground" />
          </RowPressable>
        ) : null}
      </View>
      {rows.slice(0, limit).map((row, index) => (
        <ActivityItem key={row.id} row={row} index={index} onPress={row.onPress} />
      ))}

      {rows.length > limit ? (
        <RowPressable
          accessibilityRole="button"
          className="min-h-[44px] justify-center"
          onPress={() => setBrowse(true)}
        >
          <Text textRole="footnote" className="font-t3-medium text-primary-text">
            {m(msg("Show all"))} ({rows.length})
          </Text>
        </RowPressable>
      ) : null}
      {browse ? (
        <ActivityBrowser title={title} rows={rows} onClose={() => setBrowse(false)} />
      ) : null}
    </View>
  );
}
function ActivityItem({
  row,
  index,
  onPress,
}: {
  row: ActivityRow;
  index: number;
  onPress: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const state = activityStatus(row, gt, m);
  const time = useRelativeTime(row.updatedAt);
  return (
    <RowPressable
      accessibilityRole="button"
      accessibilityState={{ selected: !!row.current }}
      accessibilityLabel={[row.title, row.context, state?.label, time].filter(Boolean).join(", ")}
      className={index ? "border-t border-border-subtle" : undefined}
      onPress={onPress}
    >
      <View className="min-h-14 flex-row items-center gap-3 py-3">
        <View className="min-w-0 flex-1 gap-1">
          <Text textRole="body" className="text-foreground" numberOfLines={2}>
            {row.title}
          </Text>
          {state || row.context ? (
            <View className="flex-row items-center gap-2">
              {state ? (
                <Text textRole="footnote" className={`shrink ${state.color}`}>
                  {state.label}
                </Text>
              ) : null}
              {row.context ? (
                <Text
                  textRole="footnote"
                  className="shrink text-foreground-muted"
                  numberOfLines={1}
                >
                  {row.context}
                </Text>
              ) : null}
            </View>
          ) : null}
        </View>
        {row.current ? (
          <SymbolView
            name="checkmark"
            size={16}
            tintColorClassName="accent-primary-text"
            weight="semibold"
          />
        ) : null}
        <Text textRole="footnote" className="text-foreground-muted">
          {time}
        </Text>
      </View>
    </RowPressable>
  );
}

function ActivityBrowser({
  title,
  rows,
  onClose,
}: {
  title: string;
  rows: ReadonlyArray<ActivityRow>;
  onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const search = m(msg("Search"));
  const inputRef = useRef<TextInputInstance>(null);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(true);
  const afterDismiss = useRef<(() => void) | null>(null);
  const needle = query.trim().toLowerCase();
  const matches = needle
    ? rows.filter((row) =>
        [row.title, row.context, activityStatus(row, gt, m)?.label].some((value) =>
          value?.toLowerCase().includes(needle),
        ),
      )
    : rows;
  return (
    <Sheet
      title={title}
      isOpen={open}
      onClose={() => {
        onClose();
        afterDismiss.current?.();
      }}
    >
      <LegendList
        renderScrollComponent={NativeScrollView}
        data={matches}
        className="flex-1"
        keyExtractor={(row) => row.id}
        recycleItems
        estimatedItemSize={60}
        contentInsetAdjustmentBehavior="automatic"
        automaticallyAdjustKeyboardInsets
        keyboardDismissMode="on-drag"
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ paddingHorizontal: 18, paddingTop: 12, paddingBottom: 44 }}
        ListHeaderComponent={
          <View className="flex-row pb-2">
            <SearchField
              inputRef={inputRef}
              autoFocus={false}
              accessibilityLabel={search}
              placeholder={search}
              clearAccessibilityLabel={gt`Clear search`}
              value={query}
              onChangeText={setQuery}
            />
          </View>
        }
        ListEmptyComponent={
          <Text className="py-6 text-center text-foreground-muted">{gt`No results`}</Text>
        }
        renderItem={({ item, index }) => (
          <ActivityItem
            row={item}
            index={index}
            onPress={() => {
              afterDismiss.current = item.onPress;
              setOpen(false);
            }}
          />
        )}
      />
    </Sheet>
  );
}
