import {
  Alert,
  Box,
  Button,
  Checkbox,
  FormControlLabel,
  Radio,
  RadioGroup,
  Stack,
  TextField,
  Typography,
} from "@mui/material";
import { useMemo, useState } from "react";
import type { TestRequirementCitation } from "../../api";
import type { WorkItemResponseDto } from "../../data/collections/workItems";
import { useFeatureDocumentContent } from "../../data/hooks/useFeatureDocumentContent";
import { useWorkItem } from "../../data/hooks/useWorkItem";
import {
  FEATURE_REQUIREMENTS_SECTION_KEY,
  readFeatureRequirementsSection,
} from "../../utils/featureRequirementsSection";
import {
  isRequirementCitation,
  readTestRequirementCitations,
} from "../../utils/testItem";
import { MarkdownRenderer } from "../shared/MarkdownRenderer";
import { TestRequirementCitationsSection } from "../shared/TestRequirementCitationsSection";
import {
  readTestSteps,
  requirementKey,
  suggestRequirementsInDoubt,
} from "./verifyWalkthroughModel";
import { VerdictFooter } from "./VerdictFooter";

export type TestVerdictInput =
  | { verdict: "PASSED" }
  | { verdict: "SKIPPED" }
  | {
      verdict: "FAILED";
      stepIndex: number;
      note: string;
      requirementsInDoubt: TestRequirementCitation[];
    };

/** What the person saw when they gave the verdict. */
export interface SeenTest {
  id: string;
  version: string;
  steps: string[];
  requirements: TestRequirementCitation[];
}

interface TestCheckPanelProps {
  organizationId: string;
  projectId: string;
  testId: string;
  saving: boolean;
  onVerdict: (test: SeenTest, input: TestVerdictInput) => void;
  onAskForHelp: (context: string) => void;
}

const sectionText = (item: WorkItemResponseDto, key: string): string => {
  const content = item.sections?.find(
    (section) => section.key === key,
  )?.materializedMarkdown;
  return typeof content === "string" ? content.trim() : "";
};

/** One Test, read live, with the person's verdict controls. */
export const TestCheckPanel = ({
  organizationId,
  projectId,
  testId,
  saving,
  onVerdict,
  onAskForHelp,
}: TestCheckPanelProps) => {
  const {
    workItem: test,
    isLoading,
    error,
  } = useWorkItem(organizationId, "task", testId, { projectId });

  if (error) {
    return (
      <Alert severity="error" data-testid="verify-test-unavailable">
        This Test could not be read: {error.message}
      </Alert>
    );
  }
  if (!test) {
    return isLoading ? (
      <Typography color="text.secondary">Loading the Test…</Typography>
    ) : (
      <Alert severity="warning" data-testid="verify-test-unavailable">
        This Test no longer exists. Skip it to move on.
      </Alert>
    );
  }

  // Remounts when the person moves to another Test, so the form starts fresh.
  return (
    <LoadedTest
      key={test.id}
      organizationId={organizationId}
      projectId={projectId}
      test={test}
      saving={saving}
      onVerdict={onVerdict}
      onAskForHelp={onAskForHelp}
    />
  );
};

interface LoadedTestProps extends Omit<TestCheckPanelProps, "testId"> {
  test: WorkItemResponseDto;
}

const LoadedTest = ({
  organizationId,
  projectId,
  test,
  saving,
  onVerdict,
  onAskForHelp,
}: LoadedTestProps) => {
  const version = String(test.updatedAt);
  // The version the person has read. A change while it is open must be read before a verdict.
  const [seenVersion, setSeenVersion] = useState(version);
  const changed = seenVersion !== version;

  const steps = useMemo(
    () => readTestSteps(sectionText(test, "steps")),
    [test],
  );
  const checkedItems = test.sections?.find(
    (section) => section.key === "requirements",
  )?.materializedMarkdown;
  const requirements = useMemo(() => {
    const read = readTestRequirementCitations(checkedItems);
    return read.status === "valid"
      ? read.citations.filter(isRequirementCitation)
      : [];
  }, [checkedItems]);

  const [currentStep, setCurrentStep] = useState(0);
  const [failing, setFailing] = useState(false);
  const archived = test.status === "ARCHIVED";
  const goal = sectionText(test, "goal");
  const assumptions = sectionText(test, "assumptions");
  const expected = sectionText(test, "expectedOutcome");

  const seen: SeenTest = { id: test.id, version, steps, requirements };
  const mentionConfig = { organizationId, projectId };

  if (failing) {
    return (
      <FailureForm
        organizationId={organizationId}
        projectId={projectId}
        steps={steps}
        initialStep={Math.min(currentStep, Math.max(steps.length - 1, 0))}
        requirements={requirements}
        saving={saving}
        onCancel={() => setFailing(false)}
        onSave={(failure) => onVerdict(seen, { verdict: "FAILED", ...failure })}
      />
    );
  }

  return (
    <Stack spacing={2} data-testid="verify-test" data-test-id={test.id}>
      <Typography variant="h6" component="h2">
        {test.name}
      </Typography>
      {goal ? (
        <MarkdownRenderer mentionConfig={mentionConfig}>
          {goal}
        </MarkdownRenderer>
      ) : null}
      {changed ? (
        <Alert
          severity="warning"
          data-testid="verify-test-changed"
          action={
            <Button
              color="inherit"
              size="small"
              data-testid="verify-test-changed-ack"
              onClick={() => setSeenVersion(version)}
            >
              I've read it
            </Button>
          }
        >
          This Test changed while you had it open. Read it again before giving
          your verdict.
        </Alert>
      ) : null}
      {archived ? (
        <Alert severity="info">
          This Test was archived. Skip it to move on.
        </Alert>
      ) : null}
      {assumptions ? (
        <Box
          data-testid="verify-test-assumptions"
          sx={{ bgcolor: "action.hover", borderRadius: 2, px: 1.5, py: 1 }}
        >
          <Typography variant="subtitle2">Before you start</Typography>
          <MarkdownRenderer mentionConfig={mentionConfig}>
            {assumptions}
          </MarkdownRenderer>
        </Box>
      ) : null}
      <Box component="ol" data-testid="verify-test-steps" sx={{ m: 0, pl: 3 }}>
        {steps.map((step, index) => (
          <Box
            component="li"
            key={`${String(index)}-${step}`}
            data-testid="verify-test-step"
            data-step-state={
              index < currentStep
                ? "done"
                : index === currentStep
                  ? "current"
                  : "todo"
            }
            onClick={() => setCurrentStep(index)}
            sx={{
              cursor: "pointer",
              py: 0.5,
              px: 1,
              borderLeft: 3,
              borderColor: index === currentStep ? "test.main" : "transparent",
              fontWeight: index === currentStep ? 600 : 400,
              color: index < currentStep ? "text.secondary" : "text.primary",
              textDecoration: index < currentStep ? "line-through" : "none",
            }}
          >
            {step}
          </Box>
        ))}
      </Box>
      {expected ? (
        <Box
          data-testid="verify-test-expected"
          sx={{ border: 1, borderColor: "divider", borderRadius: 2, p: 1.5 }}
        >
          <Typography variant="subtitle2">What should happen</Typography>
          <MarkdownRenderer mentionConfig={mentionConfig}>
            {expected}
          </MarkdownRenderer>
        </Box>
      ) : null}
      <Box data-testid="verify-test-proves">
        <Typography variant="subtitle2">What this proves</Typography>
        <TestRequirementCitationsSection
          content={checkedItems}
          organizationId={organizationId}
          projectId={projectId}
          mentionConfig={mentionConfig}
        />
      </Box>
      <VerdictFooter
        disabled={saving || changed}
        verdictsDisabled={archived}
        onPassed={() => onVerdict(seen, { verdict: "PASSED" })}
        onWrong={() => setFailing(true)}
        onSkip={() => onVerdict(seen, { verdict: "SKIPPED" })}
        onAskForHelp={() =>
          onAskForHelp(
            `the Test "${test.name}", step ${String(currentStep + 1)}: ${steps[currentStep] ?? ""}`,
          )
        }
      />
    </Stack>
  );
};

interface FailureFormProps {
  organizationId: string;
  projectId: string;
  steps: string[];
  initialStep: number;
  requirements: TestRequirementCitation[];
  saving: boolean;
  onCancel: () => void;
  onSave: (failure: {
    stepIndex: number;
    note: string;
    requirementsInDoubt: TestRequirementCitation[];
  }) => void;
}

/** Where did it go wrong: a step, a note, and the requirements in doubt. */
const FailureForm = ({
  organizationId,
  projectId,
  steps,
  initialStep,
  requirements,
  saving,
  onCancel,
  onSave,
}: FailureFormProps) => {
  const featureIds = useMemo(
    () => [...new Set(requirements.map(({ featureId }) => featureId))],
    [requirements],
  );
  const { entries } = useFeatureDocumentContent(
    organizationId,
    projectId,
    featureIds,
  );
  const statements = useMemo(
    () =>
      requirements.map((citation) => {
        const section = entries
          .get(citation.featureId)
          ?.data?.sections?.find(
            ({ key }) => key === FEATURE_REQUIREMENTS_SECTION_KEY,
          );
        const read = readFeatureRequirementsSection(
          section?.materializedMarkdown,
        );
        const record =
          read.status === "valid"
            ? read.records.find(({ id }) => id === citation.requirementId)
            : undefined;
        return {
          key: requirementKey(citation),
          citation,
          statement: record?.statement ?? null,
        };
      }),
    [entries, requirements],
  );

  const [stepIndex, setStepIndex] = useState<number | null>(
    steps.length > 0 ? initialStep : null,
  );
  const [note, setNote] = useState("");
  // Null until the person edits it: the suggestion follows the chosen step until then.
  const [edited, setEdited] = useState<Set<string> | null>(null);
  const suggested = useMemo(
    () =>
      stepIndex === null
        ? new Set<string>()
        : suggestRequirementsInDoubt(
            steps[stepIndex] ?? "",
            statements.map(({ key, statement }) => ({
              key,
              statement: statement ?? "",
            })),
          ),
    [stepIndex, steps, statements],
  );
  const inDoubt = edited ?? suggested;

  const toggle = (key: string) => {
    const next = new Set(inDoubt);
    if (next.has(key)) {
      next.delete(key);
    } else {
      next.add(key);
    }
    setEdited(next);
  };

  return (
    <Stack spacing={2} data-testid="verify-failure-form">
      <Typography variant="h6" component="h2">
        Where did it go wrong?
      </Typography>
      {steps.length === 0 ? (
        <Alert severity="warning">
          This Test has no steps to choose from. Ask for help, or skip it.
        </Alert>
      ) : (
        <RadioGroup
          aria-label="Step that went wrong"
          data-testid="verify-failed-step"
          value={stepIndex === null ? "" : String(stepIndex)}
          onChange={(event) => {
            setStepIndex(Number(event.target.value));
            setEdited(null);
          }}
        >
          {steps.map((step, index) => (
            <FormControlLabel
              key={`${String(index)}-${step}`}
              value={String(index)}
              control={<Radio />}
              label={`${String(index + 1)}. ${step}`}
            />
          ))}
        </RadioGroup>
      )}
      <TextField
        label="What did you see?"
        multiline
        minRows={2}
        value={note}
        onChange={(event) => setNote(event.target.value)}
        slotProps={{ htmlInput: { "data-testid": "verify-failure-note" } }}
      />
      {statements.length > 0 ? (
        <Box data-testid="verify-in-doubt">
          <Typography variant="subtitle2">Requirements in doubt</Typography>
          <Stack>
            {statements.map(({ key, statement }) => (
              <FormControlLabel
                key={key}
                data-testid="verify-in-doubt-option"
                data-requirement-key={key}
                control={
                  <Checkbox
                    checked={inDoubt.has(key)}
                    onChange={() => toggle(key)}
                  />
                }
                label={statement ?? "Loading the requirement…"}
              />
            ))}
          </Stack>
        </Box>
      ) : null}
      <Stack direction="row" spacing={1}>
        <Button
          variant="contained"
          color="test"
          disabled={saving || stepIndex === null}
          data-testid="verify-save-failure"
          onClick={() =>
            stepIndex !== null &&
            onSave({
              stepIndex,
              note,
              requirementsInDoubt: statements
                .filter(({ key }) => inDoubt.has(key))
                .map(({ citation }) => citation),
            })
          }
        >
          Save and go to next check
        </Button>
        <Button data-testid="verify-cancel-failure" onClick={onCancel}>
          Back to the Test
        </Button>
      </Stack>
    </Stack>
  );
};
