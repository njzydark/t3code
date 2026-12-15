import type { AuthPairingLink } from "@t3tools/contracts";
import { AUTH_SCOPE_OPTIONS } from "@t3tools/shared/authScopeOptions";
import { msg, mSource, type M } from "gt-react";

import { describeConnectDeviceClient } from "./settings/ConnectionsSettings.logic";

export function connectDeviceApprovalRequests(
  pairingLinks: ReadonlyArray<AuthPairingLink>,
  m: M = mSource,
) {
  return pairingLinks.flatMap((link) => {
    const request = link.connectDeviceRequest;
    if (!request) return [];
    return [
      {
        id: link.id,
        expiresAt: link.expiresAt,
        description: m(
          msg`${{ device: describeConnectDeviceClient(request, m) }} wants to connect through ${{ product: request.source === "self-hosted-relay" ? m(msg("Self-hosted relay")) : "T3 Connect" }}. Approve only if it shows code ${{ code: request.verificationCode }}. Requested access: ${{
            scopes: (link.permissions ?? link.scopes)
              .map((scope) => {
                const option = AUTH_SCOPE_OPTIONS.find((option) => option.scope === scope);
                return option ? m(option.title) : scope;
              })
              .join(", "),
          }}`,
        ),
      },
    ];
  });
}
