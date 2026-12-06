import * as NodeServices from "@effect/platform-node/NodeServices";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import { subagentUserWait } from "@t3tools/shared/agentAwareness";
import * as Context from "effect/Context";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import type * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as OrchestratorMcpService from "../mcp/OrchestratorMcpService.ts";
import * as RemoteDelegation from "../peer/RemoteDelegation.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as SecretRequests from "../secrets/SecretRequests.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as CommandReceiptStore from "./CommandReceiptStore.ts";
import * as EventSink from "./EventSink.ts";
import * as ThreadLaunchService from "./ThreadLaunchService.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";
import { assert, expect, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  EventId,
  MessageId,
  NodeId,
  ORCHESTRATOR_MCP_PENDING_SECRET_NEXT,
  type OrchestrationV2ThreadProjection,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ScheduledTaskId,
  SECRET_REQUEST_UNSAVED_NOTE,
  SecretRef,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { CodexProviderCapabilitiesV2 } from "./Adapters/CodexAdapterV2.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";
import * as ProviderReplayHarness from "./testkit/ProviderReplayHarness.ts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";

const instanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId, model: "gpt-5.1-codex" };
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: (input) =>
    Effect.succeed({
      instanceId,
      driver: ProviderDriverKind.make("codex"),
      providerSessionId: input.providerSessionId,
      providerSession: {
        id: input.providerSessionId,
        driver: ProviderDriverKind.make("codex"),
        providerInstanceId: instanceId,
        status: "ready",
        cwd: input.runtimePolicy.cwd,
        model: modelSelection.model,
        capabilities: CodexProviderCapabilitiesV2,
        createdAt: now,
        updatedAt: now,
        lastError: null,
      },
      events: Stream.never,
    } as unknown as ProviderAdapter.ProviderAdapterV2SessionRuntime),
} as ProviderAdapter.ProviderAdapterV2["Service"];
const layerDatabase = SqlitePersistence.layerMemory;
const layerTest = Layer.mergeAll(
  layerDatabase,
  ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest), Layer.provide(layerDatabase)),
  EffectOutbox.layer.pipe(Layer.provide(layerDatabase)),
  ProviderReplayHarness.layerWithRegistry(
    { name: "secret-request-record" },
    ProviderAdapterRegistry.layerFromAdapters([adapter]),
    { databaseLayer: layerDatabase, runEffectWorker: false },
  ),
);

const projectId = ProjectId.make("project:secret-request-record");
const threadId = ThreadId.make("thread:secret-request-record");
const providerThreadId = ProviderThreadId.make("provider-thread:secret-request-record");
const runId = RunId.make("run:secret-request-record");
const steeredAttemptId = RunAttemptId.make("attempt:secret-request-record:2");
const originalRoot = NodeId.make("node:secret-request-record:original");
const steeredRoot = NodeId.make("node:secret-request-record:steered");
const originalTurnId = ProviderTurnId.make("provider-turn:secret-request-record:original");
const messageId = MessageId.make("message:secret-request-record");
const cardId = TurnItemId.make("turn-item:secret-request:secret-request-record");
const staleCardId = TurnItemId.make("turn-item:secret-request:secret-request-record:stale");
const now = DateTime.makeUnsafe("2026-11-11T20:00:00.000Z");

const seedRunningTurn = Effect.fn("seedRunningTurn")(function* (
  scope: string,
  openSession = false,
) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const providerSessions = yield* ProviderSessionManager.ProviderSessionManagerV2;
  const seededThreadId = ThreadId.make(`thread:${scope}`);
  const seededSessionId = ProviderSessionId.make(`session:${scope}`);
  const seededProviderThreadId = ProviderThreadId.make(`provider-thread:${scope}`);
  const seededRunId = RunId.make(`run:${scope}`);
  const seededAttemptId = RunAttemptId.make(`attempt:${scope}:1`);
  const seededRoot = NodeId.make(`node:${scope}:original`);
  const seededTurnId = ProviderTurnId.make(`provider-turn:${scope}:original`);
  yield* orchestrator.dispatch({
    type: "thread.create",
    commandId: CommandId.make(`create:${scope}`),
    threadId: seededThreadId,
    projectId,
    title: scope,
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdBy: "user",
    creationSource: "web",
  });
  if (openSession) {
    yield* providerSessions.open({
      threadId: seededThreadId,
      providerSessionId: seededSessionId,
      modelSelection,
      runtimePolicy: {
        cwd: process.cwd(),
        runtimeMode: "full-access",
        interactionMode: "default",
      },
    });
  }
  yield* projections.apply({
    id: EventId.make(`${scope}:session`),
    type: "provider-session.attached",
    threadId: seededThreadId,
    occurredAt: now,
    payload: {
      id: seededSessionId,
      driver: adapter.driver,
      providerInstanceId: instanceId,
      status: "ready",
      cwd: "/repo",
      model: modelSelection.model,
      capabilities: CodexProviderCapabilitiesV2,
      createdAt: now,
      updatedAt: now,
      lastError: null,
    },
  });
  yield* projections.apply({
    id: EventId.make(`${scope}:provider-thread`),
    type: "provider-thread.updated",
    threadId: seededThreadId,
    occurredAt: now,
    payload: {
      id: seededProviderThreadId,
      driver: adapter.driver,
      providerInstanceId: instanceId,
      providerSessionId: seededSessionId,
      appThreadId: seededThreadId,
      ownerNodeId: null,
      nativeThreadRef: { driver: adapter.driver, nativeId: `native:${scope}`, strength: "strong" },
      nativeConversationHeadRef: null,
      status: "idle",
      firstRunOrdinal: 1,
      lastRunOrdinal: 1,
      handoffIds: [],
      forkedFrom: null,
      createdAt: now,
      updatedAt: now,
    },
  });
  yield* projections.apply({
    id: EventId.make(`${scope}:run`),
    type: "run.created",
    threadId: seededThreadId,
    occurredAt: now,
    payload: {
      id: seededRunId,
      threadId: seededThreadId,
      ordinal: 1,
      providerInstanceId: instanceId,
      modelSelection,
      providerThreadId: seededProviderThreadId,
      userMessageId: MessageId.make(`message:${scope}`),
      rootNodeId: seededRoot,
      activeAttemptId: seededAttemptId,
      status: "running",
      requestedAt: now,
      startedAt: now,
      completedAt: null,
      checkpointId: null,
      contextHandoffId: null,
    },
  });
  yield* projections.apply({
    id: EventId.make(`${scope}:node`),
    type: "node.updated",
    threadId: seededThreadId,
    occurredAt: now,
    payload: {
      id: seededRoot,
      threadId: seededThreadId,
      runId: seededRunId,
      parentNodeId: null,
      rootNodeId: seededRoot,
      kind: "root_turn",
      status: "running",
      countsForRun: true,
      providerThreadId: seededProviderThreadId,
      providerTurnId: seededTurnId,
      nativeItemRef: null,
      runtimeRequestId: null,
      checkpointScopeId: null,
      startedAt: now,
      completedAt: null,
    },
  });
  yield* projections.apply({
    id: EventId.make(`${scope}:attempt-1`),
    type: "run-attempt.created",
    threadId: seededThreadId,
    occurredAt: now,
    payload: {
      id: seededAttemptId,
      runId: seededRunId,
      attemptOrdinal: 1,
      rootNodeId: seededRoot,
      providerInstanceId: instanceId,
      providerThreadId: seededProviderThreadId,
      providerTurnId: seededTurnId,
      reason: "initial",
      status: "running",
      startedAt: now,
      completedAt: null,
    },
  });
  yield* projections.apply({
    id: EventId.make(`${scope}:turn`),
    type: "provider-turn.updated",
    threadId: seededThreadId,
    occurredAt: now,
    payload: {
      id: seededTurnId,
      providerThreadId: seededProviderThreadId,
      nodeId: seededRoot,
      runAttemptId: seededAttemptId,
      nativeTurnRef: { driver: adapter.driver, nativeId: `turn:${scope}`, strength: "strong" },
      ordinal: 1,
      status: "running",
      startedAt: now,
      completedAt: null,
    },
  });

  const record = (commandId: string, nodeId: NodeId, turnItemId: TurnItemId) =>
    orchestrator.dispatch({
      type: "secret_request.record",
      commandId: CommandId.make(commandId),
      threadId: seededThreadId,
      runId: seededRunId,
      nodeId,
      turnItemId,
      label: "Booking details",
      reason: "To check the passenger in.",
      secretStatus: "pending" as const,
    });
  const readCard = (id: TurnItemId) =>
    projections
      .getThreadRecords(seededThreadId, ["turnItems"], {
        turnItemTypes: ["secret_request"],
        messageRoles: [],
      })
      .pipe(
        Effect.map((records) => {
          const item = records.turnItems.find((candidate) => candidate.id === id);
          return item?.type === "secret_request" ? item : undefined;
        }),
      );
  return {
    threadId: seededThreadId,
    runId: seededRunId,
    rootNodeId: seededRoot,
    turnId: seededTurnId,
    record,
    readCard,
  };
});

/**
 * A pending secret card must stay closable after a steering restart replaces the
 * run's root node: the call that opened it only ever carries the card's own node,
 * so rejecting that node wedges the card open forever.
 */
it.effect("closes a secret card recorded under an earlier root after a steering restart", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const { record, readCard } = yield* seedRunningTurn("secret-request-record");

    yield* record("secret-request-record:open", originalRoot, cardId);
    const opened = yield* readCard(cardId);
    assert.equal(opened?.secretStatus, "pending");
    assert.equal(opened?.providerTurnId, originalTurnId);

    // The user steers while the card waits: the run's root moves to a new attempt.
    yield* projections.apply({
      id: EventId.make("secret-request-record:run-steered"),
      type: "run.updated",
      threadId,
      occurredAt: now,
      payload: {
        id: runId,
        threadId,
        ordinal: 1,
        providerInstanceId: instanceId,
        modelSelection,
        providerThreadId,
        userMessageId: messageId,
        rootNodeId: steeredRoot,
        activeAttemptId: steeredAttemptId,
        status: "starting",
        requestedAt: now,
        startedAt: now,
        completedAt: null,
        checkpointId: null,
        contextHandoffId: null,
      },
    });
    yield* projections.apply({
      id: EventId.make("secret-request-record:attempt-2"),
      type: "run-attempt.created",
      threadId,
      occurredAt: now,
      payload: {
        id: steeredAttemptId,
        runId,
        attemptOrdinal: 2,
        rootNodeId: steeredRoot,
        providerInstanceId: instanceId,
        providerThreadId,
        providerTurnId: null,
        reason: "steering_restart",
        status: "pending",
        startedAt: null,
        completedAt: null,
      },
    });

    // The waiting call only carries the card's own node; closing must still work.
    yield* orchestrator.dispatch({
      type: "secret_request.record",
      commandId: CommandId.make("secret-request-record:close"),
      threadId,
      runId,
      nodeId: originalRoot,
      turnItemId: cardId,
      label: "Booking details",
      reason: "To check the passenger in.",
      secretStatus: "cancelled" as const,
    });
    const cancelled = yield* readCard(cardId);
    assert.equal(cancelled?.secretStatus, "cancelled");
    assert.equal(cancelled?.status, "cancelled");
    // Closing through the card's own node keeps the identity it was asked with,
    // even though the run's active attempt has no provider turn of its own.
    assert.equal(cancelled?.nodeId, originalRoot);
    assert.equal(cancelled?.providerTurnId, originalTurnId);

    // A new card may not be opened under the stale root.
    const stale = yield* Effect.flip(
      record("secret-request-record:stale-open", originalRoot, staleCardId),
    );
    assert.match(String((stale as { cause?: unknown }).cause ?? ""), /is not the root of run/);
  }).pipe(Effect.provide(layerTest)),
);

const buildSecretHarness = Effect.fn("SecretRequestRecord.buildSecretHarness")(function* () {
  const database = yield* SqlitePersistence.layerMemory.pipe(Layer.build);
  const layerDatabase = Layer.succeedContext(database);
  const layerConfig = ServerConfig.layerTest(process.cwd(), { prefix: "t3-secret-record-" }).pipe(
    Layer.provide(NodeServices.layer),
  );
  const layerOrchestrator = Layer.mergeAll(
    layerDatabase,
    ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layer), Layer.provide(layerDatabase)),
    EffectOutbox.layer.pipe(Layer.provide(layerDatabase)),
    ProviderReplayHarness.layerWithRegistry(
      { name: "secret-request-e2e" },
      ProviderAdapterRegistry.layerFromAdapters([adapter]),
      { databaseLayer: layerDatabase, runEffectWorker: false },
    ),
  );
  const layerThreads = ThreadManagementService.layer.pipe(
    Layer.provide(CommandReceiptStore.layer.pipe(Layer.provide(layerDatabase))),
    Layer.provideMerge(Layer.merge(layerOrchestrator, ServerSettings.layerTest())),
  );
  const layerSecrets = SecretRequests.layer.pipe(
    Layer.provideMerge(
      ServerSecretStore.layer.pipe(
        Layer.provide(layerConfig),
        Layer.provide(NodeServices.layer),
        Layer.provide(NodeCrypto.layer),
      ),
    ),
    Layer.provide(
      SecretResolver.layer({ drivers: [], secretProviders: Effect.succeed({}) }).pipe(
        Layer.provide(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
      ),
    ),
    Layer.provideMerge(layerThreads),
    Layer.provide(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
  );
  const layerMcp = OrchestratorMcpService.layer.pipe(
    Layer.provide(Layer.mock(ThreadLaunchService.ThreadLaunchService)({})),
    Layer.provide(Layer.mock(GitVcsDriver.GitVcsDriver)({})),
    Layer.provide(
      Layer.mock(ProviderRegistry.ProviderRegistry)({ getProviders: Effect.succeed([]) }),
    ),
    Layer.provide(Layer.mock(ProjectService.ProjectService)({ getById: () => Effect.succeedNone })),
    Layer.provide(Layer.mock(RemoteDelegation.RemoteDelegation)({})),
    Layer.provide(Layer.mock(ScheduledTaskService.ScheduledTaskService)({})),
    Layer.provide(ProviderAdapterRegistry.layerFromAdapters([adapter])),
    Layer.provideMerge(layerSecrets),
    Layer.provideMerge(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
    Layer.fresh,
  );
  const services = yield* Layer.build(layerMcp);
  return {
    mcp: Context.get(services, OrchestratorMcpService.OrchestratorMcpService),
    secretRequests: Context.get(services, SecretRequests.SecretRequests),
    secretStore: Context.get(services, ServerSecretStore.ServerSecretStore),
    orchestrator: Context.get(services, Orchestrator.OrchestratorV2),
    projections: Context.get(services, ProjectionStore.ProjectionStoreV2),
    sink: Context.get(services, EventSink.EventSinkV2),
    sql: Context.get(database, SqlClient.SqlClient),
    fs: Context.get(services, FileSystem.FileSystem),
    path: Context.get(services, Path.Path),
  };
});

type SecretHarness = Effect.Success<ReturnType<typeof buildSecretHarness>>;

const scopeFor = (targetThreadId: ThreadId): McpInvocationContext.McpInvocationScope => ({
  environmentId: EnvironmentId.make("environment:secret-record-e2e"),
  requestNamespace: `provider-session:${targetThreadId}`,
  thread: {
    threadId: targetThreadId,
    providerSessionId: `provider-session:${targetThreadId}`,
    providerInstanceId: instanceId,
  },
  client: undefined,
  capabilities: new Set(["orchestration"]),
  issuedAt: 1,
});

const seedRunningThread = Effect.fn("SecretRequestRecord.seedRunningThread")(function* (
  h: SecretHarness,
  targetThreadId: ThreadId,
  targetProjectId = projectId,
) {
  const startedAt = yield* DateTime.now;
  yield* h.orchestrator.dispatch({
    type: "thread.create",
    commandId: CommandId.make(`command:create:${targetThreadId}`),
    threadId: targetThreadId,
    projectId: targetProjectId,
    title: `Thread ${targetThreadId}`,
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdBy: "user",
    creationSource: "web",
  });
  yield* h.orchestrator.dispatch({
    type: "message.dispatch",
    commandId: CommandId.make(`command:start:${targetThreadId}`),
    threadId: targetThreadId,
    messageId: MessageId.make(`message:start:${targetThreadId}`),
    text: "Need user secret to continue",
    attachments: [],
    dispatchMode: { type: "start_immediately" },
    createdBy: "user",
    creationSource: "web",
  });
  const projection = yield* h.orchestrator.getThreadProjection(targetThreadId);
  const activeRun = projection.runs[0]!;
  yield* h.sink.write({
    commandId: CommandId.make(`command:running:${targetThreadId}`),
    events: [
      {
        id: EventId.make(`event:running:${targetThreadId}`),
        type: "run.updated",
        threadId: targetThreadId,
        runId: activeRun.id,
        ...(activeRun.rootNodeId === null ? {} : { nodeId: activeRun.rootNodeId }),
        providerInstanceId: instanceId,
        occurredAt: startedAt,
        payload: { ...activeRun, status: "running", startedAt },
      },
    ],
  });
  return activeRun;
});

const completeRun = Effect.fn("SecretRequestRecord.completeRun")(function* (
  h: SecretHarness,
  targetThreadId: ThreadId,
  targetRunId: RunId,
) {
  const completedAt = yield* DateTime.now;
  const projection = yield* h.orchestrator.getThreadProjection(targetThreadId);
  const targetRun = projection.runs.find((candidate) => candidate.id === targetRunId)!;
  yield* h.sink.write({
    commandId: CommandId.make(`command:complete:${targetRunId}`),
    events: [
      {
        id: EventId.make(`event:complete:${targetRunId}`),
        type: "run.updated",
        threadId: targetThreadId,
        runId: targetRunId,
        ...(targetRun.rootNodeId === null ? {} : { nodeId: targetRun.rootNodeId }),
        providerInstanceId: instanceId,
        occurredAt: completedAt,
        payload: { ...targetRun, status: "completed", completedAt },
      },
    ],
  });
});

const storedSqliteText = Effect.fn("SecretRequestRecord.storedSqliteText")(function* (
  h: SecretHarness,
) {
  const tables = yield* h.sql<{ readonly name: string }>`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
  `;
  const rows = yield* Effect.forEach(tables, ({ name }) =>
    h.sql.unsafe<Record<string, unknown>>(`SELECT * FROM "${name}"`),
  );
  const text = rows
    .flat()
    .map((row) => JSON.stringify(row))
    .join("\n");
  expect(text).toContain("secret_request");
  return text;
});

const secretNotifications = (projection: OrchestrationV2ThreadProjection) => ({
  messages: projection.messages.filter((message) => message.notification !== undefined),
  items: projection.turnItems.filter((item) => item.type === "notification"),
});

it.live.each([
  {
    name: "secretRef",
    request: {
      label: "GitHub token",
      reason: "Publishes the release.",
      clientRequestId: "wake-secret-ref",
    },
    answer: { type: "save" as const, secret: "ghp_super_secret_wake_token" },
    leakedStrings: ["ghp_super_secret_wake_token"],
  },
  {
    name: "single file delivery",
    request: {
      label: "Deploy passphrase",
      reason: "Decrypts the bundle.",
      delivery: "file" as const,
      clientRequestId: "wake-file-single",
    },
    answer: { type: "save" as const, secret: "correct-horse-battery-passphrase" },
    leakedStrings: ["correct-horse-battery-passphrase"],
  },
  {
    name: "multi-field file delivery",
    request: {
      label: "Staging credentials",
      reason: "Signs into staging.",
      fields: [
        { name: "email", label: "Email", secret: false },
        { name: "password", label: "Password" },
      ],
      clientRequestId: "wake-file-fields",
    },
    answer: {
      type: "save" as const,
      values: { email: "qa-secret-user@example.test", password: "qa-super-secret-password" },
    },
    leakedStrings: ["qa-secret-user@example.test", "qa-super-secret-password"],
  },
])("wakes a completed thread on $name without leaking secrets to SQLite", (scenario) =>
  Effect.scoped(
    Effect.gen(function* () {
      const h = yield* buildSecretHarness();
      const targetThreadId = ThreadId.make(`thread:wake:${scenario.request.clientRequestId}`);
      const firstRun = yield* seedRunningThread(h, targetThreadId);

      const asked = yield* h.mcp.requestSecret(scopeFor(targetThreadId), scenario.request);
      expect(asked).toMatchObject({
        status: "pending",
        next: ORCHESTRATOR_MCP_PENDING_SECRET_NEXT,
      });
      if (asked.status !== "pending") return;
      const cardId = TurnItemId.make(asked.turnItemId);

      yield* completeRun(h, targetThreadId, firstRun.id);

      const waitingSqlShell = yield* h.orchestrator.getThreadShell(targetThreadId);
      const waitingProjection = yield* h.orchestrator.getThreadProjection(targetThreadId);
      const waitingMemoryShell = ProjectionStore.threadShellFromProjection(waitingProjection);
      for (const shell of [waitingSqlShell, waitingMemoryShell]) {
        expect(shell?.pendingRuntimeRequest).toMatchObject({
          id: cardId,
          kind: "user_input",
          blocking: true,
          userOnly: true,
        });
      }
      expect(yield* h.projections.getSettlementCandidates(targetThreadId)).toEqual([]);

      yield* h.secretRequests.answer({
        threadId: targetThreadId,
        turnItemId: cardId,
        answer: scenario.answer,
      });

      const afterProjection = yield* h.orchestrator.getThreadProjection(targetThreadId);
      const card = afterProjection.turnItems.find((item) => item.id === cardId);
      expect(card).toMatchObject({
        type: "secret_request",
        status: "completed",
        secretStatus: "saved",
      });
      expect(
        (yield* h.orchestrator.getThreadShell(targetThreadId))?.pendingRuntimeRequest,
      ).toBeNull();
      expect(
        ProjectionStore.threadShellFromProjection(afterProjection).pendingRuntimeRequest,
      ).toBeNull();

      expect(afterProjection.runs.length).toBe(2);
      const wakeRun = afterProjection.runs.find((run) => run.ordinal === 2)!;
      const { messages, items } = secretNotifications(afterProjection);
      expect(messages).toHaveLength(1);
      expect(items).toHaveLength(1);
      const wakeMessage = messages[0]!;
      expect(wakeMessage.runId).toBe(wakeRun.id);
      expect(wakeMessage.notification).toMatchObject({
        source: { kind: "background_task" },
        outcome: "completed",
      });

      if (scenario.name === "secretRef") {
        const refMatch = /secret-ref:[0-9a-f]{32}/.exec(wakeMessage.text);
        expect(refMatch).not.toBeNull();
        const ref = SecretRef.make(refMatch![0]);
        expect(yield* h.secretRequests.consume({ ref, projectId })).toBe(
          (scenario.answer as { readonly secret: string }).secret,
        );
        const reuse = yield* Effect.flip(h.secretRequests.consume({ ref, projectId }));
        expect(reuse.reason).toBe("ref_unavailable");
      } else if (scenario.name === "single file delivery") {
        const pathMatch = /`([^`]+)`/.exec(wakeMessage.text);
        expect(pathMatch).not.toBeNull();
        const filePath = pathMatch![1]!;
        const stat = yield* h.fs.stat(filePath);
        const dirStat = yield* h.fs.stat(h.path.dirname(filePath));
        expect(stat.mode & 0o777).toBe(0o600);
        expect(dirStat.mode & 0o777).toBe(0o700);
        expect(yield* h.fs.readFileString(filePath)).toBe(
          (scenario.answer as { readonly secret: string }).secret,
        );
      } else {
        const expectedValues = (
          scenario.answer as { readonly values: Readonly<Record<string, string>> }
        ).values;
        for (const [name, expected] of Object.entries(expectedValues)) {
          const fieldMatch = new RegExp(`- ${name}: \`([^\`]+)\``).exec(wakeMessage.text);
          expect(fieldMatch).not.toBeNull();
          const filePath = fieldMatch![1]!;
          const stat = yield* h.fs.stat(filePath);
          expect(stat.mode & 0o777).toBe(0o600);
          expect(yield* h.fs.readFileString(filePath)).toBe(expected);
        }
      }

      const sqliteDump = yield* storedSqliteText(h);
      for (const secretValue of scenario.leakedStrings) {
        expect(sqliteDump).not.toContain(secretValue);
      }
    }),
  ),
);

it.live("wakes a completed thread when the user declines a pending secret card", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const h = yield* buildSecretHarness();
      const targetThreadId = ThreadId.make("thread:wake:declined");
      const firstRun = yield* seedRunningThread(h, targetThreadId);

      const asked = yield* h.mcp.requestSecret(scopeFor(targetThreadId), {
        label: "Deploy key",
        reason: "Not strictly needed.",
        clientRequestId: "wake-declined",
      });
      if (asked.status !== "pending") return assert.fail("expected pending secret card");
      const cardId = TurnItemId.make(asked.turnItemId);

      yield* completeRun(h, targetThreadId, firstRun.id);
      yield* h.secretRequests.answer({
        threadId: targetThreadId,
        turnItemId: cardId,
        answer: { type: "decline" },
      });

      const projection = yield* h.orchestrator.getThreadProjection(targetThreadId);
      expect(projection.turnItems.find((item) => item.id === cardId)).toMatchObject({
        type: "secret_request",
        status: "cancelled",
        secretStatus: "declined",
      });
      expect(projection.runs).toHaveLength(2);
      const { messages } = secretNotifications(projection);
      expect(messages).toHaveLength(1);
      expect(messages[0]?.notification).toMatchObject({
        source: { kind: "background_task" },
        outcome: "cancelled",
      });
      expect(messages[0]?.text).toContain(SECRET_REQUEST_UNSAVED_NOTE.declined);
    }),
  ),
);

it.live("queues the secret wake behind an active running turn", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const h = yield* buildSecretHarness();
      const targetThreadId = ThreadId.make("thread:wake:while-running");
      const firstRun = yield* seedRunningThread(h, targetThreadId);

      const input = {
        label: "Signing token",
        reason: "Signs the package.",
        clientRequestId: "wake-while-running",
      };
      const asked = yield* h.mcp.requestSecret(scopeFor(targetThreadId), input);
      if (asked.status !== "pending") return assert.fail("expected pending secret card");
      const cardId = TurnItemId.make(asked.turnItemId);

      yield* h.secretRequests.answer({
        threadId: targetThreadId,
        turnItemId: cardId,
        answer: { type: "save", secret: "active-turn-secret" },
      });

      const projection = yield* h.orchestrator.getThreadProjection(targetThreadId);
      const activeRunAfter = projection.runs.find((run) => run.id === firstRun.id);
      const queuedRun = projection.runs.find((run) => run.ordinal === 2);
      expect(activeRunAfter?.status).toBe("running");
      expect(queuedRun?.status).toBe("queued");
      const { messages } = secretNotifications(projection);
      expect(messages).toHaveLength(1);
      expect(messages[0]?.runId).toBe(queuedRun?.id);
      expect(messages[0]?.notification?.outcome).toBe("completed");

      const retry = yield* h.mcp.requestSecret(scopeFor(targetThreadId), input);
      expect(retry.status).toBe("saved");
      if (retry.status !== "saved" || !("secretRef" in retry)) {
        return assert.fail("expected saved secretRef on idempotent retry");
      }
      expect(yield* h.secretRequests.consume({ ref: retry.secretRef, projectId })).toBe(
        "active-turn-secret",
      );
    }),
  ),
);

it.live.each(["thread.stop", "thread.archive", "thread.settle"] as const)(
  "%s closes open pending secret cards without waking and rejects later answers",
  (action) =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* buildSecretHarness();
        const targetThreadId = ThreadId.make(`thread:reverse:${action}`);
        const firstRun = yield* seedRunningThread(h, targetThreadId);

        const asked = yield* h.mcp.requestSecret(scopeFor(targetThreadId), {
          label: "Registry password",
          reason: "Uploads artifacts.",
          delivery: "file",
          clientRequestId: `reverse-${action}`,
        });
        if (asked.status !== "pending") return assert.fail("expected pending secret card");
        const cardId = TurnItemId.make(asked.turnItemId);

        if (action !== "thread.stop") {
          yield* completeRun(h, targetThreadId, firstRun.id);
        }

        if (action === "thread.stop") {
          yield* h.orchestrator.dispatch({
            type: "thread.stop",
            commandId: CommandId.make(`command:stop:${targetThreadId}`),
            threadId: targetThreadId,
          });
        } else if (action === "thread.archive") {
          yield* h.orchestrator.dispatch({
            type: "thread.archive",
            commandId: CommandId.make(`command:archive:${targetThreadId}`),
            threadId: targetThreadId,
          });
        } else {
          yield* h.orchestrator.dispatch({
            type: "thread.settle",
            commandId: CommandId.make(`command:settle:${targetThreadId}`),
            threadId: targetThreadId,
          });
        }

        const projection = yield* h.orchestrator.getThreadProjection(targetThreadId);
        expect(projection.turnItems.find((item) => item.id === cardId)).toMatchObject({
          type: "secret_request",
          status: "cancelled",
          secretStatus: "cancelled",
        });
        expect(secretNotifications(projection).messages).toEqual([]);
        if (action !== "thread.archive") {
          expect(
            (yield* h.orchestrator.getThreadShell(targetThreadId))?.pendingRuntimeRequest,
          ).toBeNull();
        }

        const lateAnswer = yield* Effect.flip(
          h.secretRequests.answer({
            threadId: targetThreadId,
            turnItemId: cardId,
            answer: { type: "save", secret: "too-late-secret" },
          }),
        );
        expect(lateAnswer.reason).toBe("already_answered");

        const filesDir = h.path.join(h.secretStore.directory!, "files");
        if (yield* h.fs.exists(filesDir)) {
          expect(yield* h.fs.readDirectory(filesDir)).toEqual([]);
        }
        expect(
          yield* h.secretRequests.savedRef({ threadId: targetThreadId, turnItemId: cardId }),
        ).toEqual(Option.none());

        if (action === "thread.settle") {
          const lateRecord = yield* Effect.flip(
            h.orchestrator.dispatch({
              type: "secret_request.record",
              commandId: CommandId.make(`command:late-record:${targetThreadId}`),
              threadId: targetThreadId,
              runId: firstRun.id,
              nodeId: firstRun.rootNodeId!,
              turnItemId: TurnItemId.make(`turn-item:late:${action}`),
              label: "Late credential",
              reason: "Should fail on completed run.",
              secretStatus: "pending",
            }),
          );
          expect(String((lateRecord as { cause?: unknown }).cause ?? "")).toMatch(/is not active/);
        }
      }),
    ),
);

it.live(
  "starts a parent subagent follow-up when a completed subagent secret card is answered",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* buildSecretHarness();
        const parentThread = ThreadId.make("thread:secret-parent");
        const parentRun = yield* seedRunningThread(h, parentThread);

        yield* h.orchestrator.dispatch({
          type: "delegated_task.request",
          commandId: CommandId.make("command:delegate:secret-child"),
          parentThreadId: parentThread,
          parentRunId: parentRun.id,
          parentNodeId: parentRun.rootNodeId!,
          task: "Configure staging credentials",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          createdBy: "agent",
          creationSource: "mcp",
        });
        const parentProjectionBefore = yield* h.orchestrator.getThreadProjection(parentThread);
        const originalTask = parentProjectionBefore.subagents[0]!;
        const childThread = originalTask.childThreadId!;
        const initialChildRun = (yield* h.orchestrator.getThreadProjection(childThread)).runs[0]!;

        const asked = yield* h.mcp.requestSecret(scopeFor(childThread), {
          label: "Staging API token",
          reason: "Runs smoke tests on staging.",
          clientRequestId: "child-secret",
        });
        if (asked.status !== "pending") return assert.fail("expected pending child secret card");
        const cardId = TurnItemId.make(asked.turnItemId);

        // Child finishes its turn with the secret card left pending; original task reports completion.
        yield* completeRun(h, childThread, initialChildRun.id);
        const finishedAt = yield* DateTime.now;
        yield* h.sink.write({
          commandId: CommandId.make("command:complete:original-subagent"),
          events: [
            {
              id: EventId.make("event:complete:original-subagent"),
              type: "subagent.updated",
              threadId: parentThread,
              runId: parentRun.id,
              nodeId: originalTask.id,
              driver: originalTask.driver,
              providerInstanceId: instanceId,
              occurredAt: finishedAt,
              payload: {
                ...originalTask,
                status: "completed",
                result: "Opened the staging API token request for the user.",
                completedAt: finishedAt,
                updatedAt: finishedAt,
              },
            },
          ],
        });

        const pendingChildShell = yield* h.orchestrator.getThreadShell(childThread);
        expect(pendingChildShell?.pendingRuntimeRequest).toMatchObject({
          id: cardId,
          kind: "user_input",
          blocking: true,
          userOnly: true,
        });
        expect(subagentUserWait(pendingChildShell!)).not.toBeNull();

        yield* h.secretRequests.answer({
          threadId: childThread,
          turnItemId: cardId,
          answer: { type: "save", secret: "child-subagent-secret" },
        });

        const childAfter = yield* h.orchestrator.getThreadProjection(childThread);
        const wakeRun = childAfter.runs.find((run) => run.ordinal === 2)!;
        expect(wakeRun).toBeDefined();
        expect(wakeRun.delegatedTaskId).toBeDefined();
        expect(secretNotifications(childAfter).messages).toHaveLength(1);

        const parentAfter = yield* h.orchestrator.getThreadProjection(parentThread);
        const followupTask = parentAfter.subagents.find(
          (task) => task.id === wakeRun.delegatedTaskId,
        );
        expect(followupTask).toBeDefined();
        expect(followupTask?.id).not.toBe(originalTask.id);
        expect(followupTask?.childThreadId).toBe(childThread);
        expect(followupTask?.result).toBeNull();
      }),
    ),
);

it.effect(
  "dismisses pending secret cards on user steers, restarts, and interrupts, keeps them on queued or automatic steers, and awaits steer settlement",
  () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const outbox = yield* EffectOutbox.EffectOutboxV2;
      const seeded = yield* seedRunningTurn("secret-steer-dismiss", true);

      // Queued messages, agent steers, and scheduled steers leave the pending card open;
      // promoting the queued message to a user steer dismisses it immediately.
      const promotedCard = TurnItemId.make("turn-item:secret:promoted");
      yield* seeded.record("open:promoted", seeded.rootNodeId, promotedCard);
      assert.isNotNull(
        (yield* orchestrator.getThreadShell(seeded.threadId))?.pendingRuntimeRequest,
      );

      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("queue-while-secret"),
        threadId: seeded.threadId,
        messageId: MessageId.make("message:queued"),
        text: "after this, check the lights",
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        createdBy: "user",
        creationSource: "web",
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("agent-steer-while-secret"),
        threadId: seeded.threadId,
        messageId: MessageId.make("message:agent-steer"),
        text: "background agent update",
        attachments: [],
        dispatchMode: { type: "steer_active", targetRunId: seeded.runId },
        createdBy: "agent",
        creationSource: "mcp",
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("scheduled-steer-while-secret"),
        threadId: seeded.threadId,
        messageId: MessageId.make("message:scheduled-steer"),
        text: "scheduled reminder",
        attachments: [],
        dispatchMode: { type: "steer_active", targetRunId: seeded.runId },
        createdBy: "user",
        creationSource: "server",
        scheduledTaskId: ScheduledTaskId.make("task:scheduled-secret"),
      });
      assert.equal((yield* seeded.readCard(promotedCard))?.secretStatus, "pending");

      const queuedRun = (yield* orchestrator.getThreadProjection(seeded.threadId)).runs.find(
        (run) => run.status === "queued",
      )!;
      yield* orchestrator.dispatch({
        type: "queued-message.promote-to-steer",
        commandId: CommandId.make("promote-steer"),
        threadId: seeded.threadId,
        queuedRunId: queuedRun.id,
        targetRunId: seeded.runId,
      });
      assert.equal((yield* seeded.readCard(promotedCard))?.secretStatus, "cancelled");
      assert.isNull((yield* orchestrator.getThreadShell(seeded.threadId))?.pendingRuntimeRequest);

      // Direct active user steer dismisses the card and `awaitActiveSteerDelivery` waits until settled.
      const directCard = TurnItemId.make("turn-item:secret:direct");
      yield* seeded.record("open:direct", seeded.rootNodeId, directCard);
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("direct-steer"),
        threadId: seeded.threadId,
        messageId: MessageId.make("message:direct-steer"),
        text: "im signed into it with google",
        attachments: [],
        dispatchMode: { type: "steer_active", targetRunId: seeded.runId },
        createdBy: "user",
        creationSource: "web",
      });
      assert.equal((yield* seeded.readCard(directCard))?.secretStatus, "cancelled");
      assert.isNull((yield* orchestrator.getThreadShell(seeded.threadId))?.pendingRuntimeRequest);

      const waiter = yield* orchestrator
        .awaitActiveSteerDelivery(seeded.threadId)
        .pipe(Effect.forkChild({ startImmediately: true }));
      yield* Effect.yieldNow;
      assert.isUndefined(waiter.pollUnsafe());
      const cancelledIds = yield* outbox.cancelUnsettled({
        threadId: seeded.threadId,
        effectTypes: ["provider-turn.steer"],
        reason: "settled in test",
      });
      assert.isAbove(cancelledIds.length, 0);
      yield* outbox.signalCancellations(cancelledIds);
      yield* Fiber.join(waiter);

      // Interrupt-restart steer dismisses pending cards before the worker runs.
      const restartCard = TurnItemId.make("turn-item:secret:restart");
      yield* seeded.record("open:restart", seeded.rootNodeId, restartCard);
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("restart-steer"),
        threadId: seeded.threadId,
        messageId: MessageId.make("message:restart-steer"),
        text: "start over with google",
        attachments: [],
        dispatchMode: { type: "restart_active", targetRunId: seeded.runId },
        createdBy: "user",
        creationSource: "web",
      });
      assert.equal((yield* seeded.readCard(restartCard))?.secretStatus, "cancelled");

      // `run.interrupt` (Stop or interrupt-then-queue restart) also dismisses pending cards.
      const interrupted = yield* seedRunningTurn("secret-interrupt-dismiss");
      const interruptCard = TurnItemId.make("turn-item:secret:interrupt");
      yield* interrupted.record("open:interrupt", interrupted.rootNodeId, interruptCard);
      yield* orchestrator.dispatch({
        type: "run.interrupt",
        commandId: CommandId.make("interrupt-while-secret"),
        threadId: interrupted.threadId,
        runId: interrupted.runId,
        reason: "user_stop",
      });
      assert.equal((yield* interrupted.readCard(interruptCard))?.secretStatus, "cancelled");
      assert.isNull(
        (yield* orchestrator.getThreadShell(interrupted.threadId))?.pendingRuntimeRequest,
      );
      yield* orchestrator.awaitActiveSteerDelivery(interrupted.threadId);
    }).pipe(Effect.provide(layerTest)),
);
