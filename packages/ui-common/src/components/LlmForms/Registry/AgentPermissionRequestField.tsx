import {
  Alert,
  Button,
  Divider,
  Paper,
  Stack,
  Typography,
} from "@mui/material";
import React from "react";
import { DiffRenderer } from "../../SuggestedContent/DiffRenderer";
import type { PermissionDecision } from "../../AgentSession/runtime/types";
import { useSubmitControllerAuthorizedPermissionDecision } from "../../../data/hooks/useSubmitControllerAuthorizedPermissionDecision";
import { getCodeLanguageFromFilePath } from "./codeLanguageUtils";
import type { FieldComponentProps, FieldConfig } from "./types";
import {
  type AgentRequestPermissionPayload,
  MessageStatus,
} from "../../../api";
import { useProjectAccess } from "../../ProjectAccess";

type PermissionDeliveryState =
  "idle" | "queued" | "in-flight" | "sent" | "delivered" | "failed";

type JsonObject = Record<string, unknown>;

interface EditToolPermissionDetails {
  toolName: "Edit";
  filePath: string;
  oldString: string | null;
  newString: string | null;
  replaceAll: boolean | null;
}

const DELIVERY_STATE_LABEL: Record<PermissionDeliveryState, string> = {
  idle: "Pending",
  queued: "Queued",
  "in-flight": "In Flight",
  sent: "Sent",
  delivered: "Delivered",
  failed: "Failed",
};

interface PermissionRequestFieldConfig extends Omit<FieldConfig, "payload"> {
  payload: AgentRequestPermissionPayload;
}

export interface AgentPermissionRequestFieldProps extends Omit<
  FieldComponentProps<AgentRequestPermissionPayload>,
  "config"
> {
  config: PermissionRequestFieldConfig;
}

const isRecord = (value: unknown): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const readString = (value: unknown): string | null => {
  if (typeof value !== "string") {
    return null;
  }

  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

const readStringByKeys = (
  record: JsonObject,
  keys: readonly string[],
): string | null => {
  for (const key of keys) {
    const value = readString(record[key]);
    if (value) {
      return value;
    }
  }

  return null;
};

const readBooleanByKeys = (
  record: JsonObject,
  keys: readonly string[],
): boolean | null => {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "boolean") {
      return value;
    }
  }

  return null;
};

const readRecordByKeys = (
  record: JsonObject,
  keys: readonly string[],
): JsonObject | null => {
  for (const key of keys) {
    const value = record[key];
    if (isRecord(value)) {
      return value;
    }
  }

  return null;
};

const parseEditToolPermissionDetails = (
  rawEvent: AgentRequestPermissionPayload["rawEvent"],
): EditToolPermissionDetails | null => {
  if (!isRecord(rawEvent)) {
    return null;
  }

  const toolName = readStringByKeys(rawEvent, ["toolName", "tool_name"]);
  if (!toolName || toolName.toLowerCase() !== "edit") {
    return null;
  }

  const toolInput = readRecordByKeys(rawEvent, ["toolInput", "tool_input"]);
  if (!toolInput) {
    return null;
  }

  const filePath = readStringByKeys(toolInput, ["file_path", "filePath"]);
  if (!filePath) {
    return null;
  }

  return {
    toolName: "Edit",
    filePath,
    oldString: readStringByKeys(toolInput, ["old_string", "oldString"]),
    newString: readStringByKeys(toolInput, ["new_string", "newString"]),
    replaceAll: readBooleanByKeys(toolInput, ["replace_all", "replaceAll"]),
  };
};

const isRedundantReason = (
  reason: string | null,
  permissionType: string,
  target: string | null,
): boolean => {
  if (!reason || !target) {
    return false;
  }

  const normalizedReason = reason.trim().toLowerCase();
  const normalizedPermissionType = permissionType.trim().toLowerCase();
  const normalizedTarget = target.trim().toLowerCase();

  return (
    normalizedReason === normalizedTarget ||
    normalizedReason === `${normalizedPermissionType}: ${normalizedTarget}` ||
    normalizedReason === `${normalizedPermissionType} ${normalizedTarget}`
  );
};

const dedupeStrings = (values: readonly string[]): string[] => {
  const seen = new Set<string>();
  const uniqueValues: string[] = [];

  for (const value of values) {
    if (seen.has(value)) {
      continue;
    }

    seen.add(value);
    uniqueValues.push(value);
  }

  return uniqueValues;
};

const SinglePermissionRequestField: React.FC<
  AgentPermissionRequestFieldProps
> = ({ config, context, disabled = false, isSubmitted = false }) => {
  const { startAgentSessions } = useProjectAccess();
  const { organizationId, projectId, agentSessionId } = context;
  const { submit: submitControllerDecision } =
    useSubmitControllerAuthorizedPermissionDecision(
      organizationId,
      projectId,
      agentSessionId,
    );
  const [deliveryState, setDeliveryState] =
    React.useState<PermissionDeliveryState>("idle");
  const [deliveryError, setDeliveryError] = React.useState<string | null>(null);
  const [submittedDecision, setSubmittedDecision] =
    React.useState<PermissionDecision | null>(null);

  const payload = config.payload;
  const permissionRequest = payload.permissionRequest;
  const isAntigravity = permissionRequest.agentType === "antigravity";
  const command = readString(payload.enrichmentMetadata?.["command"]);
  // Older Antigravity cards have no option inventory. Keep the basic controls
  // so the runner can validate the decision against the pending ACP request.
  const availableDecisions =
    permissionRequest.availableDecisions ??
    (isAntigravity
      ? ["approve", "deny"]
      : ["approve", "always_approve", "whitelist", "deny"]);
  // The persisted decision is the source of truth; fall back to the in-flight
  // submittedDecision for the pre-flush window so the live submit highlights
  // immediately before the message update round-trips.
  // A card closed without a decision lapsed: nothing is waiting for an answer.
  const expired =
    context.messageStatus === MessageStatus.Completed && !payload.decision;
  const resolvedDecision =
    payload.decision ??
    (expired || deliveryState === "sent" || deliveryState === "failed"
      ? null
      : submittedDecision);
  const visibleDecision =
    resolvedDecision ??
    (!expired && deliveryState === "sent" ? submittedDecision : null);
  const editToolDetails = React.useMemo(
    () => parseEditToolPermissionDetails(payload.rawEvent),
    [payload.rawEvent],
  );
  const targetFile =
    editToolDetails?.filePath ?? permissionRequest.referencedFiles[0] ?? null;
  const summarizedRequest = command
    ? "Command execution request"
    : targetFile
      ? `${permissionRequest.permissionType} request for ${targetFile}`
      : `${permissionRequest.permissionType} request`;
  // The command is already shown in full, so a reason that only repeats it adds
  // nothing.
  const repeatsShownTarget = [command, targetFile].some((target) =>
    isRedundantReason(
      permissionRequest.reason ?? null,
      permissionRequest.permissionType,
      target,
    ),
  );
  const shouldShowReason =
    !repeatsShownTarget && Boolean(permissionRequest.reason);
  const additionalReferencedFiles = React.useMemo(() => {
    const uniqueFiles = dedupeStrings(permissionRequest.referencedFiles);
    if (!targetFile) {
      return uniqueFiles;
    }

    return uniqueFiles.filter((filePath) => filePath !== targetFile);
  }, [permissionRequest.referencedFiles, targetFile]);
  const diffContent =
    editToolDetails?.oldString && editToolDetails.newString
      ? {
          oldContent: editToolDetails.oldString,
          newContent: editToolDetails.newString,
        }
      : null;
  const diffLanguage = getCodeLanguageFromFilePath(
    editToolDetails?.filePath ?? null,
  );

  const shouldDisableDecisionButtons =
    disabled ||
    expired ||
    isSubmitted ||
    resolvedDecision !== null ||
    deliveryState === "queued" ||
    deliveryState === "in-flight" ||
    deliveryState === "delivered";

  const handleDecisionClick = React.useCallback(
    async (decision: PermissionDecision) => {
      if (shouldDisableDecisionButtons) {
        return;
      }

      if (!agentSessionId) {
        setDeliveryError(
          "Missing agent session id — cannot route permission decision.",
        );
        setDeliveryState("failed");
        return;
      }

      const decisionRequest = {
        decision,
        requestId: permissionRequest.id,
        sessionId: permissionRequest.sessionId,
        agentType: permissionRequest.agentType,
        reason: null,
        idempotencyToken: permissionRequest.idempotencyToken,
      };

      setDeliveryError(null);
      setSubmittedDecision(decision);
      setDeliveryState("queued");

      await Promise.resolve();
      setDeliveryState("in-flight");

      try {
        await submitControllerDecision(decisionRequest);
        // The control endpoint confirms dispatch to the machine. The card's
        // persisted decision confirms that Antigravity accepted the choice.
        setDeliveryState(isAntigravity ? "sent" : "delivered");
      } catch (error) {
        const errorMessage =
          error instanceof Error
            ? error.message
            : "Failed to route permission response.";
        setDeliveryError(errorMessage);
        setDeliveryState("failed");
      }
    },
    [
      agentSessionId,
      isAntigravity,
      permissionRequest.agentType,
      permissionRequest.id,
      permissionRequest.idempotencyToken,
      permissionRequest.sessionId,
      shouldDisableDecisionButtons,
      submitControllerDecision,
    ],
  );

  return (
    <Stack spacing={2} data-testid={`permission-request-field-${config.field}`}>
      <Stack
        spacing={1}
        data-testid={`permission-request-details-${permissionRequest.id}`}
      >
        <Typography
          variant="subtitle2"
          data-testid={`permission-request-summary-${permissionRequest.id}`}
        >
          {summarizedRequest}
        </Typography>

        {command ? (
          <Typography
            component="code"
            variant="body2"
            sx={{
              fontFamily: "monospace",
              whiteSpace: "pre-wrap",
              overflowWrap: "anywhere",
            }}
          >
            {command}
          </Typography>
        ) : null}

        {shouldShowReason ? (
          <Typography
            variant="body2"
            data-testid={`permission-request-reason-${permissionRequest.id}`}
          >
            {`Reason: ${permissionRequest.reason}`}
          </Typography>
        ) : null}

        {permissionRequest.agentIntent ? (
          <Typography
            variant="body2"
            data-testid={`permission-request-agent-intent-${permissionRequest.id}`}
          >
            {`Agent intent: ${permissionRequest.agentIntent}`}
          </Typography>
        ) : null}

        {editToolDetails?.replaceAll ? (
          <Typography
            variant="body2"
            data-testid={`permission-request-edit-replace-all-${permissionRequest.id}`}
          >
            Replace all matches in target file
          </Typography>
        ) : null}

        {diffContent ? (
          <Stack
            spacing={0.5}
            data-testid={`permission-request-diff-${permissionRequest.id}`}
          >
            <Typography variant="caption" color="text.secondary">
              Requested changes
            </Typography>
            <DiffRenderer
              oldContent={diffContent.oldContent}
              newContent={diffContent.newContent}
              viewMode="split-code"
              codeLanguage={diffLanguage}
            />
          </Stack>
        ) : null}

        {additionalReferencedFiles.length > 0 ? (
          <Stack
            spacing={0.5}
            data-testid={`permission-request-referenced-files-${permissionRequest.id}`}
          >
            <Typography variant="caption" color="text.secondary">
              Referenced files
            </Typography>
            {additionalReferencedFiles.map((referencedFile, index) => (
              <Typography
                key={`${referencedFile}-${String(index)}`}
                variant="body2"
                sx={{ fontFamily: "monospace" }}
                data-testid={`permission-request-referenced-file-${
                  permissionRequest.id
                }-${String(index)}`}
              >
                {referencedFile}
              </Typography>
            ))}
          </Stack>
        ) : null}
      </Stack>

      {startAgentSessions && (
        <Stack direction="row" spacing={1} justifyContent="flex-start">
          {availableDecisions.includes("approve") && (
            <Button
              variant={
                resolvedDecision === "approve" ? "contained" : "outlined"
              }
              color="success"
              disabled={shouldDisableDecisionButtons}
              onClick={() => {
                void handleDecisionClick("approve");
              }}
              data-testid={`permission-request-approve-${permissionRequest.id}`}
            >
              Approve
            </Button>
          )}
          {availableDecisions.includes("always_approve") && (
            <Button
              variant={
                resolvedDecision === "always_approve" ? "contained" : "outlined"
              }
              color="success"
              disabled={shouldDisableDecisionButtons}
              onClick={() => {
                void handleDecisionClick("always_approve");
              }}
              data-testid={`permission-request-always-approve-${permissionRequest.id}`}
            >
              Always Approve
            </Button>
          )}
          {availableDecisions.includes("whitelist") && (
            <Button
              variant={
                resolvedDecision === "whitelist" ? "contained" : "outlined"
              }
              color="success"
              disabled={shouldDisableDecisionButtons}
              onClick={() => {
                void handleDecisionClick("whitelist");
              }}
              data-testid={`permission-request-whitelist-${permissionRequest.id}`}
            >
              Whitelist
            </Button>
          )}
          {availableDecisions.includes("deny") && (
            <Button
              variant={resolvedDecision === "deny" ? "contained" : "outlined"}
              color="error"
              disabled={shouldDisableDecisionButtons}
              onClick={() => {
                void handleDecisionClick("deny");
              }}
              data-testid={`permission-request-deny-${permissionRequest.id}`}
            >
              Deny
            </Button>
          )}
        </Stack>
      )}

      {availableDecisions.length === 0 && !resolvedDecision ? (
        <Alert severity="warning">
          The provider offered no supported decisions for this request.
        </Alert>
      ) : null}

      {expired ? (
        <Typography
          variant="caption"
          color="text.secondary"
          data-testid={`permission-request-expired-${permissionRequest.id}`}
        >
          Expired
        </Typography>
      ) : null}

      {visibleDecision ? (
        <Typography
          variant="caption"
          color="text.secondary"
          data-testid={`permission-request-submitted-decision-${permissionRequest.id}`}
        >
          {`Decision: ${
            visibleDecision === "always_approve"
              ? "always approve"
              : visibleDecision === "whitelist"
                ? "whitelisted"
                : visibleDecision
          }${
            !payload.decision ? ` (${DELIVERY_STATE_LABEL[deliveryState]})` : ""
          }`}
        </Typography>
      ) : null}

      {deliveryError ? (
        <Alert
          severity="error"
          data-testid={`permission-request-delivery-error-${permissionRequest.id}`}
        >
          {deliveryError}
        </Alert>
      ) : null}
    </Stack>
  );
};

type GroupedRowState = {
  decision: PermissionDecision;
  delivery: PermissionDeliveryState;
  error: string | null;
};

const decisionLabel = (decision: PermissionDecision): string =>
  decision === "approve"
    ? "Approved"
    : decision === "deny"
      ? "Denied"
      : decision === "always_approve"
        ? "Always approved"
        : "Whitelisted";

const approvalExplanation = (toolName: string): string => {
  switch (toolName) {
    case "SandboxNetworkAccess":
      return "Approving lets the agent connect to that host.";
    case "WebSearch":
      return "Approving lets the agent run that search.";
    case "WebFetch":
      return "Approving lets the agent fetch that page.";
    default:
      return `Approving lets the agent make that ${toolName} request.`;
  }
};

/**
 * One card for several same-tool requests: a row per request with its own
 * decision, plus approve/deny for every row still undecided. A group decision
 * is one decision per row, so each covers exactly the row it names.
 */
const GroupedPermissionRequestField: React.FC<
  AgentPermissionRequestFieldProps & {
    rows: NonNullable<AgentRequestPermissionPayload["groupedRequests"]>;
  }
> = ({ config, context, rows, disabled = false }) => {
  const { startAgentSessions } = useProjectAccess();
  const { organizationId, projectId, agentSessionId } = context;
  const { submit: submitControllerDecision } =
    useSubmitControllerAuthorizedPermissionDecision(
      organizationId,
      projectId,
      agentSessionId,
    );
  const [rowStates, setRowStates] = React.useState<
    Record<string, GroupedRowState>
  >({});
  const permissionRequest = config.payload.permissionRequest;

  // The persisted decision is the source of truth; the local state covers the
  // window before the message update round-trips. A closed card's undecided
  // rows lapsed, whatever was clicked here.
  const closed = context.messageStatus === MessageStatus.Completed;
  const decisionFor = (row: (typeof rows)[number]): PermissionDecision | null =>
    (row.decision as PermissionDecision | null | undefined) ??
    (closed ? null : rowStates[row.requestId]?.decision) ??
    null;
  const undecidedRows = rows.filter((row) => decisionFor(row) === null);

  const submitRow = React.useCallback(
    async (requestId: string, decision: PermissionDecision) => {
      const setRow = (state: GroupedRowState) => {
        setRowStates((current) => ({ ...current, [requestId]: state }));
      };

      if (!agentSessionId) {
        setRow({
          decision,
          delivery: "failed",
          error: "Missing agent session id — cannot route permission decision.",
        });
        return;
      }

      setRow({ decision, delivery: "in-flight", error: null });
      try {
        await submitControllerDecision({
          decision,
          requestId,
          sessionId: permissionRequest.sessionId,
          agentType: permissionRequest.agentType,
          reason: null,
          idempotencyToken:
            requestId === permissionRequest.id
              ? permissionRequest.idempotencyToken
              : requestId,
        });
        setRow({ decision, delivery: "delivered", error: null });
      } catch (error) {
        setRow({
          decision,
          delivery: "failed",
          error:
            error instanceof Error
              ? error.message
              : "Failed to route permission response.",
        });
      }
    },
    [
      agentSessionId,
      permissionRequest.agentType,
      permissionRequest.id,
      permissionRequest.idempotencyToken,
      permissionRequest.sessionId,
      submitControllerDecision,
    ],
  );

  const submitAll = async (decision: PermissionDecision) => {
    for (const row of undecidedRows) {
      await submitRow(row.requestId, decision);
    }
  };

  const isRowLocked = (row: (typeof rows)[number]): boolean =>
    disabled ||
    closed ||
    decisionFor(row) !== null ||
    rowStates[row.requestId]?.delivery === "in-flight";

  const requestCountLabel = `${String(rows.length)} ${
    rows.length === 1 ? "request" : "requests"
  }`;

  return (
    <Paper
      variant="outlined"
      sx={{ overflow: "hidden" }}
      data-testid={`permission-request-field-${config.field}`}
    >
      <Stack spacing={0.5} sx={{ p: 2 }}>
        <Typography
          variant="subtitle1"
          sx={{ fontWeight: 600 }}
          data-testid={`permission-request-summary-${permissionRequest.id}`}
        >
          {`${permissionRequest.permissionType} · ${requestCountLabel}`}
        </Typography>
        <Typography
          variant="body2"
          color="text.secondary"
          data-testid={`permission-request-explanation-${permissionRequest.id}`}
        >
          {approvalExplanation(permissionRequest.permissionType)}
        </Typography>
      </Stack>

      {rows.map((row, rowIndex) => {
        const decision = decisionFor(row);
        const rowState = rowStates[row.requestId];
        return (
          <React.Fragment key={row.requestId}>
            {rowIndex > 0 && <Divider />}
            <Stack
              spacing={1}
              sx={{ p: 2 }}
              data-testid={`permission-request-row-${row.requestId}`}
            >
              <Stack
                direction="row"
                spacing={2}
                alignItems="center"
                justifyContent="space-between"
                flexWrap="wrap"
                useFlexGap
              >
                <Typography
                  variant="body1"
                  sx={{
                    fontFamily: "monospace",
                    fontWeight: 500,
                    overflowWrap: "anywhere",
                    minWidth: 0,
                    flex: 1,
                  }}
                >
                  {row.description}
                </Typography>
                <Stack direction="row" spacing={1} alignItems="center">
                  {closed && !decision ? (
                    <Typography
                      variant="body2"
                      color="text.secondary"
                      data-testid={`permission-request-expired-${row.requestId}`}
                    >
                      Expired
                    </Typography>
                  ) : null}
                  {decision ? (
                    <Typography
                      variant="body2"
                      color={
                        decision === "deny" ? "error.main" : "success.main"
                      }
                      sx={{ fontWeight: 600 }}
                      data-testid={`permission-request-submitted-decision-${row.requestId}`}
                    >
                      {`${decisionLabel(decision)}${
                        !row.decision && rowState
                          ? ` (${DELIVERY_STATE_LABEL[rowState.delivery]})`
                          : ""
                      }`}
                    </Typography>
                  ) : null}
                  {startAgentSessions && (
                    <Button
                      size="small"
                      variant={
                        decision === "approve" ? "contained" : "outlined"
                      }
                      color="success"
                      disabled={isRowLocked(row)}
                      onClick={() => {
                        void submitRow(row.requestId, "approve");
                      }}
                      data-testid={`permission-request-approve-${row.requestId}`}
                    >
                      Approve
                    </Button>
                  )}
                  {startAgentSessions && (
                    <Button
                      size="small"
                      variant={decision === "deny" ? "contained" : "outlined"}
                      color="error"
                      disabled={isRowLocked(row)}
                      onClick={() => {
                        void submitRow(row.requestId, "deny");
                      }}
                      data-testid={`permission-request-deny-${row.requestId}`}
                    >
                      Deny
                    </Button>
                  )}
                </Stack>
              </Stack>
              {rowState?.error ? (
                <Alert
                  severity="error"
                  data-testid={`permission-request-delivery-error-${row.requestId}`}
                >
                  {rowState.error}
                </Alert>
              ) : null}
            </Stack>
          </React.Fragment>
        );
      })}

      <Divider />
      {closed && undecidedRows.length > 0 ? null : undecidedRows.length > 0 ? (
        startAgentSessions && (
          <Stack
            direction="row"
            spacing={1}
            alignItems="center"
            flexWrap="wrap"
            useFlexGap
            sx={{ p: 2, bgcolor: "action.hover" }}
            data-testid={`permission-request-group-actions-${permissionRequest.id}`}
          >
            <Typography
              variant="body2"
              color="text.secondary"
              sx={{ flex: 1, minWidth: 0 }}
            >
              {`Applies to the ${String(undecidedRows.length)} ${
                undecidedRows.length === 1 ? "request" : "requests"
              } not yet decided`}
            </Typography>
            <Button
              variant="outlined"
              color="success"
              disabled={disabled}
              onClick={() => {
                void submitAll("approve");
              }}
              data-testid={`permission-request-approve-all-${permissionRequest.id}`}
            >
              Approve all
            </Button>
            <Button
              variant="outlined"
              color="error"
              disabled={disabled}
              onClick={() => {
                void submitAll("deny");
              }}
              data-testid={`permission-request-deny-all-${permissionRequest.id}`}
            >
              Deny all
            </Button>
          </Stack>
        )
      ) : (
        <Typography
          variant="body2"
          color="text.secondary"
          sx={{ p: 2, bgcolor: "action.hover" }}
          data-testid={`permission-request-all-decided-${permissionRequest.id}`}
        >
          All requests decided
        </Typography>
      )}
    </Paper>
  );
};

export const AgentPermissionRequestField: React.FC<
  AgentPermissionRequestFieldProps
> = (props) => {
  const rows = props.config.payload.groupedRequests;

  return rows && rows.length > 0 ? (
    <GroupedPermissionRequestField {...props} rows={rows} />
  ) : (
    <SinglePermissionRequestField {...props} />
  );
};
