import { BotRoomId, EnvironmentId } from "@t3tools/contracts";
import { createFileRoute } from "@tanstack/react-router";

import { BotRoomView } from "../components/bots/BotRoomView";

function BotRoomRoute() {
  const { environmentId, roomId } = Route.useParams();
  return (
    <BotRoomView
      environmentId={EnvironmentId.make(environmentId)}
      roomId={BotRoomId.make(roomId)}
    />
  );
}

export const Route = createFileRoute("/_chat/bots/rooms/$environmentId/$roomId")({
  component: BotRoomRoute,
});
