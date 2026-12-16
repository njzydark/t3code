import { BotId, BotSha256Hex } from "@t3tools/contracts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import * as NodePath from "@effect/platform-node/NodePath";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import * as BotWorkspaceService from "./BotWorkspaceService.ts";

const makeWorkspaceLayer = (tmpDir: string) =>
  BotWorkspaceService.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        NodeFileSystem.layer,
        NodePath.layer,
        NodeCrypto.layer,
        ServerConfig.ServerConfig.layerTest(tmpDir, { prefix: "bot-ws-test" }).pipe(
          Layer.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer)),
        ),
      ),
    ),
  );

const expectWorkspaceErrorCode = (
  exit: Exit.Exit<unknown, BotWorkspaceService.BotWorkspaceError>,
  expectedCode: "validation" | "conflict" | "io",
  context?: string,
) => {
  assert.isTrue(Exit.isFailure(exit), context);
  if (Exit.isFailure(exit)) {
    const failure = exit.cause.reasons.find((reason) => reason._tag === "Fail");
    assert.isDefined(failure, context);
    assert.strictEqual(failure?.error.code, expectedCode, context);
  }
};

describe("BotWorkspaceService", () => {
  it.effect(
    "reads, writes, and lists core and topic workspace files with SHA-256 concurrency checks",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const tmpDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bot-ws-rw-" });
        const workspace = yield* BotWorkspaceService.BotWorkspaceService.pipe(
          Effect.provide(makeWorkspaceLayer(tmpDir)),
        );

        const botId = BotId.make("bot:workspace-rw");
        const initialMissing = yield* workspace.readWorkspaceFile(botId, "SOUL.md");
        assert.isNull(initialMissing);

        // Creating a missing core file with expectedSha256: null succeeds and computes SHA-256.
        const createdSoul = yield* workspace.writeWorkspaceFile({
          botId,
          relativePath: "SOUL.md",
          content: "# Soul\nBe concise.\n",
          expectedSha256: null,
        });
        assert.strictEqual(createdSoul.relativePath, "SOUL.md");
        assert.strictEqual(createdSoul.kind, "soul");
        assert.strictEqual(createdSoul.content, "# Soul\nBe concise.\n");

        // Creating again with expectedSha256: null must fail with a conflict error.
        const duplicateCreateExit = yield* Effect.exit(
          workspace.writeWorkspaceFile({
            botId,
            relativePath: "SOUL.md",
            content: "# Soul\nOverwrite without sha\n",
            expectedSha256: null,
          }),
        );
        expectWorkspaceErrorCode(duplicateCreateExit, "conflict");

        // Updating with a stale SHA-256 must fail with conflict and keep previous content intact.
        const staleUpdateExit = yield* Effect.exit(
          workspace.writeWorkspaceFile({
            botId,
            relativePath: "SOUL.md",
            content: "# Soul\nStale edit\n",
            expectedSha256: BotSha256Hex.make("0".repeat(64)),
          }),
        );
        expectWorkspaceErrorCode(staleUpdateExit, "conflict");

        // Updating with the matching SHA-256 succeeds and changes the digest.
        const updatedSoul = yield* workspace.writeWorkspaceFile({
          botId,
          relativePath: "SOUL.md",
          content: "# Soul\nUpdated instructions.\n",
          expectedSha256: createdSoul.sha256,
        });
        assert.notStrictEqual(updatedSoul.sha256, createdSoul.sha256);
        assert.strictEqual(updatedSoul.content, "# Soul\nUpdated instructions.\n");

        // Writing a topic file creates topics/ and appears in listWorkspaceFiles.
        const topicFile = yield* workspace.writeWorkspaceFile({
          botId,
          relativePath: "topics/release-notes.md",
          content: "# Release notes\n- v1\n",
          expectedSha256: null,
        });
        assert.strictEqual(topicFile.kind, "topic");

        const listed = yield* workspace.listWorkspaceFiles(botId);
        assert.deepStrictEqual(
          listed.map((file) => file.relativePath),
          ["SOUL.md", "topics/release-notes.md"],
        );
      }).pipe(Effect.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer))),
  );

  it.effect(
    "rejects path traversal, disallowed filenames, and symlinks escaping the workspace root",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const tmpDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bot-ws-sec-" });
        const workspace = yield* BotWorkspaceService.BotWorkspaceService.pipe(
          Effect.provide(makeWorkspaceLayer(tmpDir)),
        );

        const botId = BotId.make("bot:workspace-security");
        const disallowedPaths = [
          "../SOUL.md",
          "topics/../SOUL.md",
          "/etc/passwd",
          "README.md",
          "topics/UPPER.md",
          "topics/nested/note.md",
        ];

        for (const badPath of disallowedPaths) {
          const readExit = yield* Effect.exit(workspace.readWorkspaceFile(botId, badPath));
          expectWorkspaceErrorCode(readExit, "validation", `expected read failure for ${badPath}`);

          const writeExit = yield* Effect.exit(
            workspace.writeWorkspaceFile({
              botId,
              relativePath: badPath,
              content: "blocked",
            }),
          );
          expectWorkspaceErrorCode(
            writeExit,
            "validation",
            `expected write failure for ${badPath}`,
          );
        }

        // Symlinked core file pointing outside the bot workspace must be rejected on read & write.
        const outsideDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bot-ws-outside-" });
        const outsideSecret = path.join(outsideDir, "secret.md");
        yield* fs.writeFileString(outsideSecret, "TOP_SECRET");

        const workspaceRoot = workspace.workspacePath(botId);
        yield* fs.makeDirectory(workspaceRoot, { recursive: true });
        yield* fs.symlink(outsideSecret, path.join(workspaceRoot, "MEMORY.md"));

        const symlinkReadExit = yield* Effect.exit(workspace.readWorkspaceFile(botId, "MEMORY.md"));
        expectWorkspaceErrorCode(symlinkReadExit, "validation");

        const symlinkWriteExit = yield* Effect.exit(
          workspace.writeWorkspaceFile({
            botId,
            relativePath: "MEMORY.md",
            content: "pwned",
          }),
        );
        expectWorkspaceErrorCode(symlinkWriteExit, "validation");
        assert.strictEqual(yield* fs.readFileString(outsideSecret), "TOP_SECRET");

        // Symlinked topics/ directory escaping the workspace must also be rejected.
        yield* fs.symlink(outsideDir, path.join(workspaceRoot, "topics"));
        const symlinkTopicWriteExit = yield* Effect.exit(
          workspace.writeWorkspaceFile({
            botId,
            relativePath: "topics/escape.md",
            content: "pwned",
          }),
        );
        expectWorkspaceErrorCode(symlinkTopicWriteExit, "validation");
        assert.isFalse(yield* fs.exists(path.join(outsideDir, "escape.md")));
      }).pipe(Effect.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer))),
  );
});
