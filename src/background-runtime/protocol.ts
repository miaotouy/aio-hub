export type BackgroundJsRuntimeRequest = {
  id: string;
  method: string;
  payload: unknown;
  timeoutMs?: number;
};

export type BackgroundJsRuntimeCandidateRequest = {
  profile: unknown;
  modelId: string;
  operation: string;
  profiles: unknown[];
  requiredCapabilities?: string[];
  allowDisabledProfile?: boolean;
};

export type BackgroundJsRuntimeCandidate = {
  profileId: string;
  modelId: string;
  adapterId: string;
};

export type BackgroundJsRuntimeResponse = {
  id: string;
  ok: boolean;
  result?: unknown;
  error?: {
    code: string;
    message: string;
  };
};

export type BackgroundJsRuntimeStatus = {
  available: boolean;
  ready: boolean;
  generation: number;
  runtimeVersion?: string;
  lastHeartbeatAt?: number;
};
