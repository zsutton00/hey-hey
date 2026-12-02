import type {
  AgentSkillSelection,
  RunAttachmentReference,
  StagedBrowserTabReference,
  ConversationStartRunRequestDtoProviderEnum,
  ServicePlaceChoice,
} from "../../api";
import type { ReasoningEffort } from "../AgentSession/runtime/types";
import type { StartRunWorktree } from "../AgentSession/useLaunchRunOrchestration";
import type {
  AgentSessionConfigEntityConversationV1,
  ProjectModeSelection,
} from "../../api/api";
import type { SessionMethod } from "../../agents/coordination/types";

export type EntityConversationProjectAssistantConfig = NonNullable<
  AgentSessionConfigEntityConversationV1["projectAssistant"]
>;

export interface GraphConversationLaunchInput {
  prompt: string;
  /** Uploaded files delivered with the first message; empty when none. */
  attachments?: RunAttachmentReference[];
  /** The Shared Browser tab opened before the session, which it takes over; null when none. */
  stagedBrowserTab?: StagedBrowserTabReference | null;
  skillSelection?: AgentSkillSelection;
  provider: ConversationStartRunRequestDtoProviderEnum;
  model?: string | null;
  reasoningEffort?: ReasoningEffort | null;
  machineId: string;
  /** Optional repository-bound Service context; omitted for graph-only mode. */
  serviceId?: string;
  /** Where the selected Service works; only present with `serviceId`. */
  servicePlaceChoices?: ServicePlaceChoice[];
  fastMode?: boolean;
  projectAssistant?: EntityConversationProjectAssistantConfig;
  disableCodexSystemPrompt?: boolean;
  /**
   * The built-in mode chosen in Discuss. Omitted for an ordinary
   * conversation; when present its handler runs every turn instead of the
   * Entity Conversation handler.
   */
  sessionMethod?: SessionMethod;
  /**
   * The project's Agent Mode chosen in Discuss. The conversation stays a
   * normal conversation; the platform captures the mode when it is created.
   */
  projectModeSelection?: ProjectModeSelection;
}

/** The session-wide worktree is set only for a WORKTREE choice. */
export const worktreeFor = (
  choices: readonly ServicePlaceChoice[],
): { worktree?: StartRunWorktree } => {
  const worktreeChoice = choices.find((choice) => choice.kind === "WORKTREE");

  return worktreeChoice?.kind === "WORKTREE"
    ? { worktree: { enabled: true, branch: worktreeChoice.branch } }
    : {};
};
