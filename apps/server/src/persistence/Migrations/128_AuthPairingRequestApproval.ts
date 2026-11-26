import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const columnsOf = (table: "auth_pairing_links" | "auth_sessions") =>
    sql<{ readonly name: string }>`PRAGMA table_info(${sql(table)})`.pipe(
      Effect.map((rows) => new Set(rows.map((row) => row.name))),
    );
  const pairingColumns = yield* columnsOf("auth_pairing_links");
  if (!pairingColumns.has("approved_at")) {
    yield* sql`ALTER TABLE auth_pairing_links ADD COLUMN approved_at TEXT`;
  }
  if (!pairingColumns.has("authorization_source")) {
    yield* sql`ALTER TABLE auth_pairing_links ADD COLUMN authorization_source TEXT`;
  }
  const sessionColumns = yield* columnsOf("auth_sessions");
  if (!sessionColumns.has("authorization_source")) {
    yield* sql`ALTER TABLE auth_sessions ADD COLUMN authorization_source TEXT`;
  }
  for (const table of ["auth_pairing_links", "auth_sessions"] as const) {
    yield* sql`
      UPDATE ${sql(table)} SET authorization_source = 'relay-auto'
      WHERE subject = 'self-hosted-relay-group' AND authorization_source IS NULL
    `;
  }
});
