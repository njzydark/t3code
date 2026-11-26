import { describe, expect, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { runMigrations } from "../Migrations.ts";
import Migration0128 from "./128_AuthPairingRequestApproval.ts";

describe("128_AuthPairingRequestApproval", () => {
  it.effect(
    "backfills only historical grants and sessions with an unambiguous Relay subject",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* runMigrations({ toMigrationInclusive: 127 });
        for (const subject of ["self-hosted-relay-group", "one-time-token", "cloud-connect"]) {
          yield* sql`
          INSERT INTO auth_pairing_links (id, credential, method, scopes, subject, created_at, expires_at)
          VALUES (${subject}, ${subject}, 'one-time-token', '[]', ${subject},
            '2026-11-27T00:00:00.000Z', '2026-11-27T00:10:00.000Z')
        `;
          yield* sql`
          INSERT INTO auth_sessions (session_id, subject, scopes, method, issued_at, expires_at)
          VALUES (${subject}, ${subject}, '[]', 'dpop-access-token',
            '2026-11-27T00:00:00.000Z', '2026-11-27T01:00:00.000Z')
        `;
        }
        yield* runMigrations();
        for (const table of ["auth_pairing_links", "auth_sessions"]) {
          expect(
            yield* sql`
          SELECT subject, authorization_source FROM ${sql(table)} ORDER BY subject
        `,
          ).toEqual([
            { subject: "cloud-connect", authorization_source: null },
            { subject: "one-time-token", authorization_source: null },
            { subject: "self-hosted-relay-group", authorization_source: "relay-auto" },
          ]);
        }
        expect(yield* sql`SELECT approved_at FROM auth_pairing_links`).toEqual([
          { approved_at: null },
          { approved_at: null },
          { approved_at: null },
        ]);
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("upgrades databases that recorded the legacy fork migration at id 120", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 119 });
      yield* Migration0128;
      yield* sql`
        INSERT INTO effect_sql_migrations (migration_id, name)
        VALUES (120, 'AuthPairingRequestApproval')
      `;
      yield* runMigrations();
      expect(
        yield* sql<{ readonly migration_id: number; readonly name: string }>`
          SELECT migration_id, name FROM effect_sql_migrations
          WHERE migration_id IN (120, 128)
          ORDER BY migration_id
        `,
      ).toEqual([
        { migration_id: 120, name: "PeerLinkReachabilityErrors" },
        { migration_id: 128, name: "AuthPairingRequestApproval" },
      ]);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );
});
