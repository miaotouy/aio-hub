import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { LlmProfile } from "../../src/types/llm-profiles";
import {
  RECALL_SCENARIO_SCHEMA_VERSION,
  recallChatScenarios,
} from "./fixtures/recall-scenarios";
import { buildRecallWorkflowManifestForCorpus } from "./fixtures/recall-workflow";
import {
  seedRecallWorkflowFixtures,
  seedRecallWorkspaceConfig,
} from "./support/fixture-seeder";
import {
  DECISION_ARBITRATION_IDS,
  seedDecisionArbitrationFixtures,
} from "./support/decision-arbitration-fixture";
import {
  BACKGROUND_TASK_APPROVAL_IDS,
  seedBackgroundTaskApprovalFixtures,
} from "./support/background-task-approval-fixture";
import { prepareExternalRecallCorpus } from "./support/external-recall-corpus";
import {
  cleanupStagedMigrationData,
  prepareMigrationFixture,
  stageMigrationFixture,
  writeE2eRunMarker,
  type StagedMigrationFixture,
} from "./support/migration-fixture";
import { startOllamaEmbeddingProxy } from "./support/ollama-embedding-proxy";
import { preflightOllamaChat } from "./support/ollama-chat-preflight";
import { preflightOllama } from "./support/ollama-preflight";
import { startOpenAiMock } from "./support/openai-mock";
import {
  type PrivateProfileLane,
  resolvePrivateProfileLane,
} from "./support/private-profile-lane";
import {
  formatPresetList,
  isExternalCorpusMode,
  parseE2eRunnerOptions,
} from "./support/runner-options";
import {
  KNOWLEDGE_CORPUS_ENV_REQUIRE,
  resolvePreparedKnowledgeCorpus,
  type PreparedKnowledgeCorpus,
} from "./support/knowledge-corpus";

let vite: ReturnType<typeof Bun.spawn> | undefined;
let mock: ReturnType<typeof startOpenAiMock> | undefined;
let ollamaEmbeddingProxy:
  ReturnType<typeof startOllamaEmbeddingProxy> | undefined;
let wdio: ReturnType<typeof Bun.spawn> | undefined;
let stopped = false;
let signalRequested = false;
const stop = () => {
  if (stopped) return;
  stopped = true;
  if (wdio && !wdio.killed) wdio.kill();
  if (vite && !vite.killed) vite.kill();
  mock?.stop();
  ollamaEmbeddingProxy?.stop();
};

const projectRoot = path.resolve(
  fileURLToPath(new URL("../..", import.meta.url))
);
const cliArgs = process.argv.slice(2);
const runnerOptions = parseE2eRunnerOptions(cliArgs);
if (runnerOptions.listPresetsRequested) {
  console.log(formatPresetList());
  process.exit(0);
}
const { nativeUiEnabled, wdioArgs } = runnerOptions;
function activeSpecFromArgs(args: string[]): string {
  const index = args.lastIndexOf("--spec");
  return index >= 0 ? (args[index + 1] ?? "") : "";
}
const explicitDataDir = process.env.AIO_E2E_DATA_DIR?.trim() || undefined;
const runSuffix =
  process.env.AIO_E2E_ID_SUFFIX?.trim() ||
  `tauri-e2e-${process.pid}-${Date.now().toString(36)}`;
const controlledRunsRoot = path.resolve(projectRoot, ".dev-data", "e2e-runs");
const runRoot = explicitDataDir
  ? path.dirname(path.resolve(projectRoot, explicitDataDir))
  : path.join(controlledRunsRoot, runSuffix);
const dataDir = path.resolve(
  projectRoot,
  explicitDataDir ?? path.join(".dev-data", "e2e-runs", runSuffix, "app-data")
);
const artifactDir = path.resolve(
  projectRoot,
  process.env.AIO_E2E_ARTIFACT_DIR?.trim() || path.join(runRoot, "artifacts")
);

/**
 * E2E 不覆盖真实插件行为，统一把示例 Native 插件置为禁用。
 *
 * 该状态不能依赖 Recall fixture seed：migration/guided-flow 等测试会跳过
 * fixture seed，但应用对缺失的插件状态默认按“启用”处理。
 */
function disableE2eNativePlugins(appDataDir: string): void {
  const pluginStateDir = path.join(appDataDir, "plugin-manager");
  const pluginStatePath = path.join(pluginStateDir, "plugin-states.json");
  const state = fs.existsSync(pluginStatePath)
    ? (JSON.parse(fs.readFileSync(pluginStatePath, "utf8")) as {
        version?: string;
        enabledStates?: Record<string, boolean>;
      })
    : {};

  fs.mkdirSync(pluginStateDir, { recursive: true });
  state.version ??= "1.0.0";
  state.enabledStates = {
    ...(state.enabledStates ?? {}),
    "native-example": false,
    "native-example-dev": false,
  };
  fs.writeFileSync(pluginStatePath, JSON.stringify(state, null, 2), "utf8");
}

const migrationFixtureId =
  runnerOptions.presetId === "migration-minimal" ||
  runnerOptions.presetId === "migration-cleanup"
    ? "legacy-file-system-v1/minimal"
    : undefined;
const shouldSeedFixtures =
  runnerOptions.presetId !== "guided-flow-baseline" &&
  !migrationFixtureId &&
  (process.env.AIO_E2E_SEED_FIXTURES === "1" ||
    (!explicitDataDir && process.env.AIO_E2E_SEED_FIXTURES !== "0"));
function resolveFrontendUrl(): { value: string; source: string } {
  const explicit = process.env.AIO_E2E_FRONTEND_URL?.trim();
  if (explicit) {
    return { value: explicit, source: "AIO_E2E_FRONTEND_URL" };
  }

  const devConfigPath = path.join(
    projectRoot,
    "src-tauri",
    "tauri.conf.dev.json"
  );
  if (fs.existsSync(devConfigPath)) {
    const devConfig = JSON.parse(fs.readFileSync(devConfigPath, "utf8")) as {
      build?: { devUrl?: unknown };
    };
    if (typeof devConfig.build?.devUrl === "string") {
      return {
        value: devConfig.build.devUrl,
        source: "src-tauri/tauri.conf.dev.json",
      };
    }
  }

  return { value: "http://localhost:1420/", source: "default" };
}

const frontendResolution = resolveFrontendUrl();
if (frontendResolution.source !== "default") {
  console.log(
    `[tauri-e2e] Frontend URL from ${frontendResolution.source}: ${frontendResolution.value}`
  );
}
const frontendUrl = new URL(frontendResolution.value);
if (
  frontendUrl.protocol !== "http:" ||
  !["localhost", "127.0.0.1"].includes(frontendUrl.hostname) ||
  frontendUrl.pathname !== "/"
) {
  throw new Error(
    "AIO_E2E_FRONTEND_URL must be a local HTTP origin with no path."
  );
}
const frontendPort = Number(frontendUrl.port || "80");
if (!Number.isInteger(frontendPort) || frontendPort < 1024) {
  throw new Error("AIO_E2E_FRONTEND_URL must use an explicit non-system port.");
}

fs.mkdirSync(artifactDir, { recursive: true });
if (!explicitDataDir) writeE2eRunMarker(runRoot, runSuffix, dataDir);

let stagedMigrationFixture: StagedMigrationFixture | undefined;
if (migrationFixtureId) {
  stagedMigrationFixture = stageMigrationFixture(
    prepareMigrationFixture(migrationFixtureId),
    dataDir
  );
}

let stagedCleanupAttempted = false;
let stagedCleanupError: unknown;
function cleanupDisposableMigrationData(): void {
  if (stagedCleanupAttempted || !stagedMigrationFixture || explicitDataDir)
    return;
  stagedCleanupAttempted = true;
  try {
    cleanupStagedMigrationData({
      runRoot,
      runId: runSuffix,
      dataDir,
      controlledRunsRoot,
    });
  } catch (error) {
    stagedCleanupError = error;
  }
}
process.once("exit", () => {
  stop();
  cleanupDisposableMigrationData();
});
process.once("SIGINT", () => {
  signalRequested = true;
  stop();
  process.exit(130);
});
process.once("SIGTERM", () => {
  signalRequested = true;
  stop();
  process.exit(143);
});

const startedAt = new Date().toISOString();
const writeEarlyRunMetadata = (value: Record<string, unknown>) => {
  fs.writeFileSync(
    path.join(artifactDir, "e2e-run.json"),
    JSON.stringify(
      {
        runSuffix,
        presetId: runnerOptions.presetId,
        lane: runnerOptions.lane.kind,
        corpusMode: runnerOptions.corpusMode,
        startedAt,
        ...value,
      },
      null,
      2
    ),
    "utf8"
  );
};

const externalRecallCorpus = isExternalCorpusMode(runnerOptions.corpusMode)
  ? await prepareExternalRecallCorpus(process.env.AIO_E2E_RECALL_SOURCE)
  : null;
if (isExternalCorpusMode(runnerOptions.corpusMode) && !externalRecallCorpus) {
  writeEarlyRunMetadata({
    status: "skipped",
    finishedAt: new Date().toISOString(),
    reason: { code: "external-recall-source-not-configured" },
  });
  console.warn(
    `[tauri-e2e] ${runnerOptions.corpusMode} lane skipped: AIO_E2E_RECALL_SOURCE is not configured.`
  );
  process.exit(0);
}

let knowledgeCorpus: PreparedKnowledgeCorpus | null = null;
if (runnerOptions.presetId === "knowledge-corpus") {
  knowledgeCorpus = await resolvePreparedKnowledgeCorpus(projectRoot);
  if (!knowledgeCorpus) {
    const prepareHint =
      "Run `bun tests/tauri-e2e/scripts/prepare-knowledge-corpus.ts` first " +
      "(add `--proxy <origin>` or set HTTPS_PROXY when the dataset origin needs a proxy).";
    if (process.env[KNOWLEDGE_CORPUS_ENV_REQUIRE] === "1") {
      throw new Error(
        `The Knowledge corpus cache is missing or stale. ${prepareHint}`
      );
    }
    writeEarlyRunMetadata({
      status: "skipped",
      finishedAt: new Date().toISOString(),
      reason: { code: "knowledge-corpus-not-prepared" },
    });
    console.warn(
      `[tauri-e2e] knowledge-corpus lane skipped: cache missing or stale. ${prepareHint}`
    );
    process.exit(0);
  }
}

const knowledgeCorpusMetadata = knowledgeCorpus
  ? {
      dir: knowledgeCorpus.dir,
      dataset: knowledgeCorpus.manifest.dataset,
      revision: knowledgeCorpus.manifest.revision,
      license: knowledgeCorpus.manifest.license,
      counts: knowledgeCorpus.manifest.counts,
    }
  : undefined;

let ollamaPreflight: Awaited<ReturnType<typeof preflightOllama>> | undefined;
let ollamaChatPreflight:
  Awaited<ReturnType<typeof preflightOllamaChat>> | undefined;
if (runnerOptions.lane.kind === "ollama") {
  ollamaPreflight = await preflightOllama({
    baseUrl: runnerOptions.lane.baseUrl,
    model: runnerOptions.lane.embeddingModelId,
    required: runnerOptions.lane.requireAvailable,
  });
  if (ollamaPreflight.status !== "success") {
    writeEarlyRunMetadata({
      status: ollamaPreflight.status === "skip" ? "skipped" : "failed",
      finishedAt: new Date().toISOString(),
      ollamaPreflight,
    });
    if (ollamaPreflight.status === "skip") {
      console.warn(
        `[tauri-e2e] Ollama lane skipped: ${ollamaPreflight.reason.code}`
      );
      process.exit(0);
    }
    throw new Error(`Ollama preflight failed: ${ollamaPreflight.reason.code}`);
  }
  if (runnerOptions.lane.chatModelId) {
    ollamaChatPreflight = await preflightOllamaChat({
      baseUrl: ollamaPreflight.baseUrl,
      model: runnerOptions.lane.chatModelId,
      required: runnerOptions.lane.requireAvailable,
    });
    if (ollamaChatPreflight.status !== "success") {
      writeEarlyRunMetadata({
        status: ollamaChatPreflight.status === "skip" ? "skipped" : "failed",
        finishedAt: new Date().toISOString(),
        ollamaPreflight,
        ollamaChatPreflight,
      });
      if (ollamaChatPreflight.status === "skip") {
        console.warn(
          `[tauri-e2e] Ollama Chat lane skipped: ${ollamaChatPreflight.reason.code}`
        );
        process.exit(0);
      }
      throw new Error(
        `Ollama Chat preflight failed: ${ollamaChatPreflight.reason.code}`
      );
    }
  }
}

let privateProfileLane: PrivateProfileLane | undefined;
if (runnerOptions.lane.kind === "private-profile") {
  const configPath = path.resolve(projectRoot, runnerOptions.lane.configPath);
  const bundle = JSON.parse(fs.readFileSync(configPath, "utf8")) as unknown;
  privateProfileLane = resolvePrivateProfileLane(bundle, {
    profileId: runnerOptions.lane.profileId,
    chatModelId: runnerOptions.lane.chatModelId,
    embeddingModelId: runnerOptions.lane.embeddingModelId,
  });
  if (shouldSeedFixtures && !runnerOptions.lane.embeddingDimension) {
    throw new Error(
      "AIO_E2E_EMBEDDING_DIMENSION is required when seeding a private profile lane."
    );
  }
}

let nativeUiHelper: string | undefined;
let nativeFileFixture: string | undefined;
let nativeDirectoryFixture: string | undefined;
if (nativeUiEnabled) {
  if (process.platform !== "win32") {
    throw new Error("Windows native UI automation requires a Windows host.");
  }
  const nativeUiProject = path.join(
    projectRoot,
    "tests",
    "windows-ui-automation",
    "AioHub.NativeUi",
    "AioHub.NativeUi.csproj"
  );
  const nativeBuild = Bun.spawn(
    [
      "dotnet",
      "build",
      nativeUiProject,
      "--configuration",
      "Release",
      "--nologo",
    ],
    {
      cwd: projectRoot,
      env: { ...process.env, DOTNET_CLI_TELEMETRY_OPTOUT: "1" },
      stdin: "ignore",
      stdout: "inherit",
      stderr: "inherit",
      windowsHide: true,
    }
  );
  if ((await nativeBuild.exited) !== 0) {
    throw new Error("Failed to build the Windows native UI automation helper.");
  }
  nativeUiHelper = path.join(
    projectRoot,
    "tests",
    "windows-ui-automation",
    "AioHub.NativeUi",
    "bin",
    "Release",
    "net8.0-windows",
    "AioHub.NativeUi.exe"
  );
  if (!fs.existsSync(nativeUiHelper)) {
    throw new Error(
      `Windows native UI automation helper not found: ${nativeUiHelper}`
    );
  }

  const nativeFixtureRoot = path.join(dataDir, "e2e-fixtures", "native-ui");
  nativeDirectoryFixture = path.join(nativeFixtureRoot, "directory-source");
  nativeFileFixture = path.join(nativeFixtureRoot, "native-selector-file.txt");
  fs.mkdirSync(nativeDirectoryFixture, { recursive: true });
  fs.writeFileSync(
    nativeFileFixture,
    "AIO Hub native file picker fixture.\n",
    "utf8"
  );
  fs.writeFileSync(
    path.join(nativeDirectoryFixture, "native-directory-file.txt"),
    "AIO Hub native directory picker fixture.\n",
    "utf8"
  );
}

async function waitForUrl(url: string, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.ok) {
        // Vite may answer the HTML shell before dependency optimization and
        // module transforms finish. Consume the body so the Tauri window starts
        // against a warmed dev server instead of its "starting" screen.
        await response.text();
        return true;
      }
    } catch {
      // The process may still be binding the port.
    }
    await Bun.sleep(250);
  }
  return false;
}

if (!(await waitForUrl(frontendUrl.href, 1_000))) {
  const viteEntry = path.join(
    projectRoot,
    "node_modules",
    "vite",
    "bin",
    "vite.js"
  );
  vite = Bun.spawn(
    [
      "node",
      viteEntry,
      "--host",
      "127.0.0.1",
      "--port",
      String(frontendPort),
      "--strictPort",
    ],
    {
      cwd: projectRoot,
      env: process.env,
      stdin: "ignore",
      stdout: "inherit",
      stderr: "inherit",
      windowsHide: true,
    }
  );
  if (!(await waitForUrl(frontendUrl.href, 30_000))) {
    vite.kill();
    throw new Error(`Vite did not become ready at ${frontendUrl.href}`);
  }
}

mock = startOpenAiMock({
  artifactDir,
  port: process.env.AIO_E2E_MOCK_PORT
    ? Number(process.env.AIO_E2E_MOCK_PORT)
    : undefined,
});
if (ollamaPreflight?.status === "success") {
  ollamaEmbeddingProxy = startOllamaEmbeddingProxy({
    targetBaseUrl: ollamaPreflight.baseUrl,
    artifactDir,
  });
}

function createMockProfile(includeEmbedding: boolean): LlmProfile {
  return {
    id: "e2e-openai-mock",
    name: "E2E Local Mock",
    type: "openai-compatible",
    baseUrl: `${mock.baseUrl}/v1`,
    apiKeys: ["e2e-local-key"],
    enabled: true,
    networkStrategy: "native",
    models: [
      {
        id: "e2e-chat",
        name: "E2E Chat",
        group: "E2E",
        provider: "openai",
        capabilities: { toolUse: true },
      },
      {
        id: "e2e-jev",
        name: "E2E JEV",
        group: "E2E",
        provider: "typesafe",
        capabilities: { decision: true },
        routing: { bindings: { decision: { adapterId: "typesafe-system-one" } } },
      },
      ...(includeEmbedding
        ? [
            {
              id: "e2e-embedding",
              name: "E2E Embedding",
              group: "E2E",
              provider: "openai",
              capabilities: { embedding: true },
            },
          ]
        : []),
    ],
    customHeaders: {},
    customEndpoints: {},
  };
}

const scenarioMetadata = {
  scenarioSchemaVersion: RECALL_SCENARIO_SCHEMA_VERSION,
  scenarioIds: recallChatScenarios.map((scenario) => scenario.id),
  requiredScenarioIds: runnerOptions.requiredScenarioIds,
};

let profiles: LlmProfile[];
let chatRole: { profileId: string; modelId: string };
let embeddingRole: {
  profileId: string;
  modelId: string;
  dimension: number | undefined;
};
let laneMetadata: Record<string, unknown>;

if (runnerOptions.lane.kind === "private-profile") {
  if (!privateProfileLane) {
    throw new Error("Private profile lane was not resolved.");
  }
  profiles = [privateProfileLane.profile];
  chatRole = {
    profileId: privateProfileLane.profile.id,
    modelId: privateProfileLane.chatModel.id,
  };
  embeddingRole = {
    profileId: privateProfileLane.profile.id,
    modelId: privateProfileLane.embeddingModel.id,
    dimension: runnerOptions.lane.embeddingDimension,
  };
  laneMetadata = privateProfileLane.metadata;
} else if (runnerOptions.lane.kind === "ollama") {
  if (
    !ollamaPreflight ||
    ollamaPreflight.status !== "success" ||
    !ollamaEmbeddingProxy
  ) {
    throw new Error("Successful Ollama preflight result is required.");
  }
  const chatModelId =
    ollamaChatPreflight?.status === "success"
      ? ollamaChatPreflight.model
      : undefined;
  const embeddingProfile: LlmProfile = {
    id: "e2e-ollama-embedding",
    name: "E2E Ollama Embedding",
    type: "ollama",
    baseUrl: ollamaEmbeddingProxy.baseUrl,
    apiKeys: [],
    enabled: true,
    networkStrategy: "proxy",
    models: [
      {
        id: ollamaPreflight.model,
        name: ollamaPreflight.model,
        group: "E2E",
        provider: "ollama",
        capabilities: { embedding: true },
      },
    ],
    customHeaders: {},
    customEndpoints: {},
  };
  const chatProfile: LlmProfile | undefined = chatModelId
    ? {
        id: "e2e-ollama-chat",
        name: "E2E Ollama Chat",
        type: "ollama",
        baseUrl: ollamaPreflight.baseUrl,
        apiKeys: [],
        enabled: true,
        networkStrategy: "proxy",
        models: [
          {
            id: chatModelId,
            name: chatModelId,
            group: "E2E",
            provider: "ollama",
            capabilities: {},
            customParameters: { think: false },
          },
        ],
        customHeaders: {},
        customEndpoints: {},
      }
    : undefined;
  profiles = chatProfile
    ? [chatProfile, embeddingProfile]
    : [createMockProfile(false), embeddingProfile];
  chatRole = chatModelId
    ? { profileId: chatProfile!.id, modelId: chatModelId }
    : { profileId: "e2e-openai-mock", modelId: "e2e-chat" };
  embeddingRole = {
    profileId: embeddingProfile.id,
    modelId: ollamaPreflight.model,
    dimension: ollamaPreflight.dimension,
  };
  laneMetadata = {
    lane: chatModelId ? "ollama-full" : "ollama-embedding+mock-chat",
    chatProfileId: chatRole.profileId,
    chatModelId: chatRole.modelId,
    embeddingProfileId: embeddingRole.profileId,
    embeddingModelId: embeddingRole.modelId,
    embeddingDimension: embeddingRole.dimension,
    endpointOrigin: ollamaPreflight.baseUrl,
    requestEvidence: chatModelId ? "tauri-log-and-state" : "state-only",
    ollamaPreflight,
    ollamaChatPreflight,
  };
} else {
  profiles = [createMockProfile(true)];
  chatRole = { profileId: "e2e-openai-mock", modelId: "e2e-chat" };
  embeddingRole = {
    profileId: "e2e-openai-mock",
    modelId: "e2e-embedding",
    dimension: 8,
  };
  laneMetadata = {
    lane: "deterministic-mock",
    chatProfileId: chatRole.profileId,
    chatModelId: chatRole.modelId,
    embeddingProfileId: embeddingRole.profileId,
    embeddingModelId: embeddingRole.modelId,
    embeddingDimension: embeddingRole.dimension,
  };
}

let recallManifest:
  ReturnType<typeof buildRecallWorkflowManifestForCorpus> | undefined;
let fixtureSeedResult:
  ReturnType<typeof seedRecallWorkflowFixtures> | undefined;
let workspaceSeedFile: string | undefined;

if (shouldSeedFixtures) {
  const profileDir = path.join(dataDir, "llm-service");
  fs.mkdirSync(profileDir, { recursive: true });
  fs.writeFileSync(
    path.join(profileDir, "profiles.json"),
    JSON.stringify(
      {
        profiles,
        version: "1.0.0",
      },
      null,
      2
    ),
    "utf8"
  );

  if (runnerOptions.presetId === "decision-arbitration") {
    const decisionFiles = seedDecisionArbitrationFixtures({
      dataDir,
      chat: chatRole,
    });
    fixtureSeedResult = {
      schemaVersion: 1,
      mode: "write",
      agentIds: [DECISION_ARBITRATION_IDS.agentId],
      sessionIds: [DECISION_ARBITRATION_IDS.sessionId],
      recallIds: [],
      files: decisionFiles,
    };
  } else if (runnerOptions.presetId === "background-task-approval") {
    const backgroundFiles = seedBackgroundTaskApprovalFixtures({
      dataDir,
      chat: chatRole,
    });
    fixtureSeedResult = {
      schemaVersion: 1,
      mode: "write",
      agentIds: [
        BACKGROUND_TASK_APPROVAL_IDS.parentAgentId,
        BACKGROUND_TASK_APPROVAL_IDS.childAgentId,
      ],
      sessionIds: [BACKGROUND_TASK_APPROVAL_IDS.sessionId],
      recallIds: [],
      files: backgroundFiles,
    };
  } else {
    if (!embeddingRole.dimension) {
      throw new Error(
        "The selected E2E lane has no resolved embedding dimension."
      );
    }
    const fixtureCorpusMode = isExternalCorpusMode(runnerOptions.corpusMode)
      ? "smoke"
      : runnerOptions.corpusMode;
    recallManifest = buildRecallWorkflowManifestForCorpus(
      {
        chat: chatRole,
        embedding: {
          profileId: embeddingRole.profileId,
          modelId: embeddingRole.modelId,
          dimension: embeddingRole.dimension,
        },
      },
      fixtureCorpusMode
    );
    if (
      runnerOptions.lane.kind === "ollama" &&
      ollamaChatPreflight?.status === "success"
    ) {
      recallManifest.agent.parameters.maxTokens = 96;
      recallManifest.agent.recallSettings.maxRecallChars = 1200;
    }
    if (!isExternalCorpusMode(runnerOptions.corpusMode)) {
      fixtureSeedResult = seedRecallWorkflowFixtures({
        dataDir,
        artifactDir,
        manifest: recallManifest,
        enabled: true,
        mode:
          process.env.AIO_E2E_FIXTURE_MODE === "verify" ? "verify" : "write",
      });
    }
    workspaceSeedFile = seedRecallWorkspaceConfig({
      dataDir,
      recallId: recallManifest.recall.id,
      embeddingProfileId: embeddingRole.profileId,
      embeddingModelId: embeddingRole.modelId,
      embeddingDimension: embeddingRole.dimension,
      mode: process.env.AIO_E2E_FIXTURE_MODE === "verify" ? "verify" : "write",
    });
    fixtureSeedResult?.files.push(workspaceSeedFile);
  }
}

if (runnerOptions.presetId === "guided-flow-baseline") {
  const lifecyclePath = path.join(dataDir, "guided-flow", "app-lifecycle.json");
  const legacyKnowledgePath = path.join(dataDir, "knowledge");
  if (fs.existsSync(lifecyclePath)) {
    throw new Error(
      `guided-flow-baseline requires missing lifecycle state: ${lifecyclePath}`
    );
  }
  if (fs.existsSync(legacyKnowledgePath)) {
    throw new Error(
      `guided-flow-baseline requires missing legacy Knowledge data: ${legacyKnowledgePath}`
    );
  }
}

disableE2eNativePlugins(dataDir);

const desktopVersion = (
  JSON.parse(
    fs.readFileSync(path.join(projectRoot, "package.json"), "utf8")
  ) as { version: string }
).version;

const env = {
  ...process.env,
  AIO_ID_SUFFIX: runSuffix,
  AIO_DATA_DIR: dataDir,
  AIO_E2E_ARTIFACT_DIR: artifactDir,
  AIO_E2E_MOCK_BASE_URL: mock.baseUrl,
  ...(ollamaPreflight?.status === "success"
    ? { AIO_E2E_OLLAMA_BASE_URL: ollamaPreflight.baseUrl }
    : {}),
  AIO_E2E_FRONTEND_URL: frontendUrl.href,
  AIO_E2E_LANE: runnerOptions.lane.kind,
  AIO_E2E_CORPUS_MODE: runnerOptions.corpusMode,
  AIO_E2E_PRESET_ID: runnerOptions.presetId ?? "custom",
  ...(runnerOptions.presetId === "guided-flow-baseline"
    ? { AIO_E2E_EXPECTED_APP_VERSION: desktopVersion }
    : {}),
  AIO_E2E_MIGRATION_SCENARIO:
    runnerOptions.presetId === "migration-cleanup" ? "cleanup" : "standard",
  AIO_E2E_CHAT_PROFILE_ID: chatRole.profileId,
  AIO_E2E_CHAT_MODEL_ID: chatRole.modelId,
  AIO_E2E_CHAT_EXPECTATION:
    runnerOptions.lane.kind === "ollama" &&
    ollamaChatPreflight?.status === "success"
      ? "response-present"
      : "preset-exact",
  AIO_E2E_REQUEST_EVIDENCE:
    runnerOptions.lane.kind === "ollama" &&
    ollamaChatPreflight?.status === "success"
      ? "tauri-log-and-state"
      : "mock-log",
  AIO_E2E_EMBEDDING_PROFILE_ID: embeddingRole.profileId,
  AIO_E2E_EMBEDDING_MODEL_ID: embeddingRole.modelId,
  ...(embeddingRole.dimension
    ? { AIO_E2E_EMBEDDING_DIMENSION: String(embeddingRole.dimension) }
    : {}),
  ...(stagedMigrationFixture
    ? {
        AIO_E2E_MIGRATION_FIXTURE_ID: stagedMigrationFixture.fixtureId,
        AIO_E2E_MIGRATION_ID: stagedMigrationFixture.manifest.migrationId,
        AIO_E2E_MIGRATION_EXPECTED_COLLECTIONS: String(
          stagedMigrationFixture.manifest.expected.collections
        ),
        AIO_E2E_MIGRATION_EXPECTED_ENTRIES: String(
          stagedMigrationFixture.manifest.expected.entries
        ),
        AIO_E2E_MIGRATION_EXPECTED_VECTORS: String(
          stagedMigrationFixture.manifest.expected.vectors
        ),
        AIO_E2E_MIGRATION_EXPECTED_PENDING_VECTORS: String(
          stagedMigrationFixture.manifest.expected.pendingVectors
        ),
        AIO_E2E_MIGRATION_EXPECTED_ISSUES: String(
          stagedMigrationFixture.manifest.expected.issues
        ),
        AIO_E2E_MIGRATION_ALLOWED_PATHS: JSON.stringify(
          stagedMigrationFixture.manifest.allowedPaths
        ),
      }
    : {}),
  ...(externalRecallCorpus
    ? {
        AIO_E2E_RECALL_SOURCE: externalRecallCorpus.sourcePath,
        AIO_E2E_RECALL_SOURCE_SHA256: externalRecallCorpus.metadata.sha256,
        AIO_E2E_RECALL_SOURCE_REVIEWED: externalRecallCorpus.metadata
          .reviewedSource
          ? "1"
          : "0",
        ...(externalRecallCorpus.metadata.expectedEntryCount
          ? {
              AIO_E2E_RECALL_EXPECTED_COUNT: String(
                externalRecallCorpus.metadata.expectedEntryCount
              ),
            }
          : {}),
        ...(externalRecallCorpus.metadata.probeEntryIds.length > 0
          ? {
              AIO_E2E_RECALL_PROBE_ENTRY_IDS:
                externalRecallCorpus.metadata.probeEntryIds.join(","),
            }
          : {}),
      }
    : {}),
  ...(knowledgeCorpus
    ? {
        AIO_E2E_KNOWLEDGE_CORPUS: knowledgeCorpus.dir,
      }
    : {}),
  ...(nativeUiEnabled
    ? {
        AIO_E2E_NATIVE_UI: "1",
        AIO_E2E_NATIVE_UI_HELPER: nativeUiHelper!,
        AIO_E2E_NATIVE_FILE: nativeFileFixture!,
        AIO_E2E_NATIVE_DIRECTORY: nativeDirectoryFixture!,
      }
    : {}),
};
const runMetadataPath = path.join(artifactDir, "e2e-run.json");
fs.writeFileSync(
  runMetadataPath,
  JSON.stringify(
    {
      runSuffix,
      presetId: runnerOptions.presetId,
      dataDir,
      artifactDir,
      mockBaseUrl: mock.baseUrl,
      corpusMode: runnerOptions.corpusMode,
      ...scenarioMetadata,
      ...laneMetadata,
      startedAt,
      status: "running",
      fixtureSeeding: shouldSeedFixtures,
      fixtureSeedResult,
      workspaceSeedFile,
      externalRecallCorpus: externalRecallCorpus?.metadata,
      knowledgeCorpus: knowledgeCorpusMetadata,
      migrationFixture: stagedMigrationFixture
        ? {
            fixtureId: stagedMigrationFixture.fixtureId,
            manifest: stagedMigrationFixture.manifest,
            copiedFiles: stagedMigrationFixture.copiedFiles,
          }
        : undefined,
      nativeUiEnabled,
      nativeUiHelper,
      nativeFileFixture,
      nativeDirectoryFixture,
    },
    null,
    2
  ),
  "utf8"
);

async function launchWdio(args: string[], phase: string, extraEnv = {}) {
  wdio = Bun.spawn(
    ["bun", "x", "wdio", "run", "tests/tauri-e2e/wdio.conf.ts", ...args],
    {
      cwd: projectRoot,
      env: {
        ...env,
        AIO_E2E_PHASE: phase,
        AIO_E2E_ACTIVE_SPEC: activeSpecFromArgs(args),
        ...extraEnv,
      },
      stdin: "inherit",
      stdout: "inherit",
      stderr: "inherit",
      windowsHide: true,
    }
  );
  return await wdio.exited;
}

function recoveryWdioArgs(spec: string): string[] {
  const args: string[] = [];
  for (let index = 0; index < wdioArgs.length; index += 1) {
    if (wdioArgs[index] === "--spec") {
      index += 1;
      continue;
    }
    args.push(wdioArgs[index]);
  }
  args.push("--spec", spec);
  return args;
}

function readJsonLines(fileName: string): Array<Record<string, unknown>> {
  const filePath = path.join(artifactDir, fileName);
  if (!fs.existsSync(filePath)) return [];
  return fs
    .readFileSync(filePath, "utf8")
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

function validateScenarioArtifacts(): void {
  const requiredIds = runnerOptions.requiredScenarioIds;
  if (requiredIds.length === 0) return;

  const stateOnlyEvidence =
    env.AIO_E2E_REQUEST_EVIDENCE === "tauri-log-and-state";
  if (stateOnlyEvidence) {
    const logFiles = fs
      .readdirSync(artifactDir)
      .filter(
        (fileName) => fileName.startsWith("wdio") && fileName.endsWith(".log")
      );
    const logText = logFiles
      .map((fileName) =>
        fs.readFileSync(path.join(artifactDir, fileName), "utf8")
      )
      .join("\n");
    if (
      !logText.includes(
        "raw request to http://127.0.0.1:11434/v1/chat/completions"
      )
    ) {
      throw new Error(
        "Ollama Chat request was not recorded by the Tauri backend."
      );
    }
    if (
      !readJsonLines("ollama-requests.jsonl").some(
        (request) =>
          request.endpoint === "/v1/embeddings" && request.status === 200
      )
    ) {
      throw new Error("Ollama Embedding request evidence is missing.");
    }
  }

  const chatRequests = readJsonLines(
    env.AIO_E2E_CHAT_EXPECTATION === "response-present"
      ? "ollama-requests.jsonl"
      : "chat-requests.jsonl"
  ).filter((request) => request.endpoint === "/v1/chat/completions");
  const unexpected = stateOnlyEvidence
    ? []
    : chatRequests.filter((request) => {
        const id =
          typeof request.scenarioId === "string" ? request.scenarioId : null;
        return !id || !requiredIds.includes(id);
      });
  if (unexpected.length > 0) {
    throw new Error(
      `Unexpected or unmatched Chat request(s): ${unexpected
        .map((request) => String(request.scenarioId ?? "<none>"))
        .join(", ")}`
    );
  }

  for (const id of requiredIds) {
    const scenario = recallChatScenarios.find((item) => item.id === id);
    if (!scenario) throw new Error(`Required Chat scenario is unknown: ${id}`);
    const requests = chatRequests.filter(
      (request) => request.scenarioId === id
    );
    if (stateOnlyEvidence) continue;
    if (requests.length === 0) {
      throw new Error(`Required Chat scenario was not consumed: ${id}`);
    }
    const expectedStatus = scenario.expected.chatStatus ?? 200;
    if (
      !requests.some(
        (request) =>
          request.status === expectedStatus &&
          (expectedStatus === 422
            ? request.mismatchReason === scenario.expected.mismatchReason
            : request.scenarioMatch === true)
      )
    ) {
      throw new Error(
        `Chat scenario did not satisfy its expected response: ${id}`
      );
    }
  }

  const resultPath = path.join(artifactDir, "scenario-results.json");
  if (!fs.existsSync(resultPath)) {
    throw new Error(
      "scenario-results.json was not produced by the Chat specs."
    );
  }
  const payload = JSON.parse(fs.readFileSync(resultPath, "utf8")) as {
    results?: Array<Record<string, unknown>>;
  };
  const results = payload.results ?? [];
  for (const id of requiredIds) {
    const scenario = recallChatScenarios.find((item) => item.id === id)!;
    const result = results.find(
      (candidate) => candidate.scenarioId === id && candidate.passed === true
    );
    if (!result) throw new Error(`Scenario result did not pass: ${id}`);
    if (result.chatStatus !== (scenario.expected.chatStatus ?? 200)) {
      throw new Error(`Scenario Chat status mismatch: ${id}`);
    }
  }
}

let exitCode = 1;
try {
  exitCode = await launchWdio(wdioArgs, "initial");
  if (signalRequested) exitCode = 130;
  if (exitCode === 0 && runnerOptions.restartSpec) {
    if (stagedMigrationFixture) {
      exitCode = await launchWdio(
        recoveryWdioArgs(runnerOptions.restartSpec),
        "recovery"
      );
    } else if (shouldSeedFixtures && recallManifest) {
      const verifyMode = { AIO_E2E_FIXTURE_MODE: "verify" };
      if (!isExternalCorpusMode(runnerOptions.corpusMode)) {
        fixtureSeedResult = seedRecallWorkflowFixtures({
          dataDir,
          artifactDir,
          manifest: recallManifest,
          enabled: true,
          mode: "verify",
        });
        fixtureSeedResult.files.push(
          seedRecallWorkspaceConfig({
            dataDir,
            recallId: recallManifest.recall.id,
            embeddingProfileId: embeddingRole.profileId,
            embeddingModelId: embeddingRole.modelId,
            embeddingDimension: embeddingRole.dimension!,
            mode: "verify",
          })
        );
      }
      exitCode = await launchWdio(
        recoveryWdioArgs(runnerOptions.restartSpec),
        "recovery",
        verifyMode
      );
    } else {
      exitCode = await launchWdio(
        recoveryWdioArgs(runnerOptions.restartSpec),
        "recovery"
      );
    }
  }
  if (exitCode === 0) {
    try {
      validateScenarioArtifacts();
    } catch (error) {
      console.error(`[tauri-e2e] Artifact validation failed: ${String(error)}`);
      exitCode = 1;
    }
  }
} catch (error) {
  console.error(`[tauri-e2e] Runner failed: ${String(error)}`);
  exitCode = 1;
} finally {
  // Signals, WDIO failures and setup exceptions all share this idempotent
  // shutdown path. Staged fixture data is disposable; explicit data roots are
  // user-owned and are never removed by the runner.
  stop();
  cleanupDisposableMigrationData();
  if (stagedCleanupError) {
    console.error(
      `[tauri-e2e] Staged migration cleanup failed: ${String(stagedCleanupError)}`
    );
    if (exitCode === 0) exitCode = 1;
  }
}
fs.writeFileSync(
  runMetadataPath,
  JSON.stringify(
    {
      runSuffix,
      presetId: runnerOptions.presetId,
      dataDir,
      artifactDir,
      mockBaseUrl: mock.baseUrl,
      corpusMode: runnerOptions.corpusMode,
      ...scenarioMetadata,
      ...laneMetadata,
      startedAt,
      finishedAt: new Date().toISOString(),
      status: exitCode === 0 ? "passed" : "failed",
      fixtureSeeding: shouldSeedFixtures,
      fixtureSeedResult,
      workspaceSeedFile,
      externalRecallCorpus: externalRecallCorpus?.metadata,
      knowledgeCorpus: knowledgeCorpusMetadata,
      migrationFixture: stagedMigrationFixture
        ? {
            fixtureId: stagedMigrationFixture.fixtureId,
            manifest: stagedMigrationFixture.manifest,
            copiedFiles: stagedMigrationFixture.copiedFiles,
          }
        : undefined,
      nativeUiEnabled,
      nativeUiHelper,
      nativeFileFixture,
      nativeDirectoryFixture,
      exitCode,
      signalRequested,
      cleanupError: stagedCleanupError ? String(stagedCleanupError) : undefined,
    },
    null,
    2
  ),
  "utf8"
);
process.exitCode = exitCode;
