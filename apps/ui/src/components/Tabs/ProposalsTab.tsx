import { proposalsClient } from "@hey-hey/ui-common/clients";
import type { ProposalResponseDto } from "@hey-hey/contracts/api";
import {
  ProposalAction as ProposalActionEnum,
  ProposalStatus as ProposalStatusEnum,
  ProposalType as ProposalTypeEnum,
  TargetEntityType as TargetEntityTypeEnum,
} from "@hey-hey/contracts/api";
import {
  FutureRevisionRowStatus,
  ProposalList,
} from "@hey-hey/ui-common/components";
import {
  Alert,
  Box,
  FormControl,
  InputLabel,
  MenuItem,
  Pagination,
  Paper,
  Select,
} from "@mui/material";
import { parseAsInteger, parseAsStringLiteral, useQueryState } from "nuqs";
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { proposalReviewPath } from "../../pages/Proposals/proposalReviewPath";
import { SegmentedToggle } from "../SegmentedToggle";
import { TabContainer } from "./TabContainer";

interface ProposalsTabProps {
  organizationId: string;
  projectId: string;
}

const PROPOSAL_SUB_TABS = ["standard", "future-revisions"] as const;
type ProposalSubTab = (typeof PROPOSAL_SUB_TABS)[number];

const SORT_OPTIONS = ["newest", "oldest", "status"] as const;
type SortOption = (typeof SORT_OPTIONS)[number];

const STATUS_FILTER_VALUES = [
  "",
  ...Object.values(ProposalStatusEnum),
] as const;
const TYPE_FILTER_VALUES = ["", ...Object.values(ProposalTypeEnum)] as const;
const ACTION_FILTER_VALUES = [
  "",
  ...Object.values(ProposalActionEnum),
] as const;
const TARGET_FILTER_VALUES = [
  "",
  ...Object.values(TargetEntityTypeEnum),
] as const;

function sortProposals(
  proposals: ProposalResponseDto[],
  sortBy: SortOption,
): ProposalResponseDto[] {
  const sorted = [...proposals];
  switch (sortBy) {
    case "newest":
      return sorted.sort(
        (a, b) =>
          new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
      );
    case "oldest":
      return sorted.sort(
        (a, b) =>
          new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime(),
      );
    case "status":
      return sorted.sort((a, b) => a.status.localeCompare(b.status));
    default:
      return sorted;
  }
}

const PAGE_SIZE = 20;

/** Approved future revisions show their application state beside the Approved indicator. */
function renderFutureRevisionStatus(
  proposal: ProposalResponseDto,
): React.ReactNode {
  if (
    proposal.action !== ProposalActionEnum.VersionedUpdate ||
    proposal.status !== ProposalStatusEnum.Approved
  ) {
    return null;
  }

  return <FutureRevisionRowStatus proposal={proposal} />;
}

export const ProposalsTab: React.FC<ProposalsTabProps> = ({
  organizationId,
  projectId,
}) => {
  const navigate = useNavigate();
  const { t } = useTranslation();

  const [proposals, setProposals] = useState<ProposalResponseDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [total, setTotal] = useState(0);

  const [subTab, setSubTab] = useQueryState(
    "proposalSubTab",
    parseAsStringLiteral(PROPOSAL_SUB_TABS).withDefault("standard"),
  );
  const showFutureRevisions = subTab === "future-revisions";
  const [page, setPage] = useQueryState(
    "proposalPage",
    parseAsInteger.withDefault(1),
  );
  const [statusFilter, setStatusFilter] = useQueryState(
    "proposalStatus",
    parseAsStringLiteral(STATUS_FILTER_VALUES).withDefault(""),
  );
  const [typeFilter, setTypeFilter] = useQueryState(
    "proposalType",
    parseAsStringLiteral(TYPE_FILTER_VALUES).withDefault(""),
  );
  const [actionFilter, setActionFilter] = useQueryState(
    "proposalAction",
    parseAsStringLiteral(ACTION_FILTER_VALUES).withDefault(""),
  );
  const [targetTypeFilter, setTargetTypeFilter] = useQueryState(
    "proposalTarget",
    parseAsStringLiteral(TARGET_FILTER_VALUES).withDefault(""),
  );
  const [sortBy, setSortBy] = useQueryState(
    "proposalSort",
    parseAsStringLiteral(SORT_OPTIONS).withDefault("newest"),
  );

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const latestRequestId = useRef(0);

  const loadProposals = useCallback(async (): Promise<void> => {
    if (!projectId || !organizationId) return;

    const requestId = ++latestRequestId.current;
    setProposals([]);
    setTotal(0);
    setLoading(true);
    setError(null);

    try {
      const offset = (page - 1) * PAGE_SIZE;
      const response = await proposalsClient.listProposals({
        organizationId,
        projectId,
        type: typeFilter || undefined,
        action: actionFilter || undefined,
        status: statusFilter || undefined,
        targetEntityType: targetTypeFilter || undefined,
        futureRevision: showFutureRevisions,
        limit: PAGE_SIZE,
        offset,
      });

      if (requestId !== latestRequestId.current) return;

      const body = response.data as {
        data?: { data: ProposalResponseDto[]; total: number };
      };
      const data = body?.data?.data ?? [];
      const responseTotal = body?.data?.total ?? 0;

      setProposals(data);
      setTotal(responseTotal);
    } catch (err: unknown) {
      if (requestId !== latestRequestId.current) return;

      const message =
        err instanceof Error ? err.message : "Failed to load proposals";
      setError(message);
    } finally {
      if (requestId === latestRequestId.current) {
        setLoading(false);
      }
    }
  }, [
    projectId,
    organizationId,
    page,
    statusFilter,
    typeFilter,
    actionFilter,
    targetTypeFilter,
    showFutureRevisions,
  ]);

  useEffect(() => {
    void loadProposals();

    return () => {
      latestRequestId.current += 1;
    };
  }, [loadProposals]);

  useEffect(() => {
    void setPage(1);
  }, [statusFilter, typeFilter, actionFilter, targetTypeFilter, setPage]);

  const sortedProposals = useMemo(
    () => sortProposals(proposals, sortBy),
    [proposals, sortBy],
  );

  const getProposalHref = useCallback(
    (proposal: ProposalResponseDto) => proposalReviewPath(projectId, proposal),
    [projectId],
  );

  const handleClickProposal = (
    proposal: ProposalResponseDto,
    event: React.MouseEvent<HTMLElement>,
  ): void => {
    if (
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      event.button !== 0
    ) {
      return;
    }
    event.preventDefault();
    navigate(proposalReviewPath(projectId, proposal));
  };

  const handleSubTabChange = (value: ProposalSubTab): void => {
    void setSubTab(value, { history: "push" });
    void setPage(1);
  };

  return (
    <TabContainer>
      <Box sx={{ mb: 2, maxWidth: "100%", minWidth: 0 }}>
        <SegmentedToggle
          segments={[
            { value: "standard", label: t("proposals.subTabs.standard") },
            {
              value: "future-revisions",
              label: t("proposals.subTabs.futureRevisions"),
            },
          ]}
          value={subTab}
          onChange={handleSubTabChange}
          mobileDropdown
        />
      </Box>
      <Paper sx={{ p: 2, mb: 2 }}>
        <Box
          sx={{
            display: "flex",
            flexDirection: { xs: "column", md: "row" },
            gap: 2,
            alignItems: "center",
          }}
        >
          <Box
            sx={{
              flex: { md: "0 0 150px" },
              width: { xs: "100%", md: "auto" },
            }}
          >
            <FormControl fullWidth size="small">
              <InputLabel>Status</InputLabel>
              <Select
                value={statusFilter}
                onChange={(e) =>
                  setStatusFilter(
                    e.target.value as (typeof STATUS_FILTER_VALUES)[number],
                  )
                }
                label="Status"
              >
                <MenuItem value="">All Statuses</MenuItem>
                {Object.values(ProposalStatusEnum).map((s) => (
                  <MenuItem key={s} value={s}>
                    {s.charAt(0) + s.slice(1).toLowerCase()}
                  </MenuItem>
                ))}
              </Select>
            </FormControl>
          </Box>

          <Box
            sx={{
              flex: { md: "0 0 150px" },
              width: { xs: "100%", md: "auto" },
            }}
          >
            <FormControl fullWidth size="small">
              <InputLabel>Type</InputLabel>
              <Select
                value={typeFilter}
                onChange={(e) =>
                  setTypeFilter(
                    e.target.value as (typeof TYPE_FILTER_VALUES)[number],
                  )
                }
                label="Type"
              >
                <MenuItem value="">All Types</MenuItem>
                {Object.values(ProposalTypeEnum).map((t) => (
                  <MenuItem key={t} value={t}>
                    {t.charAt(0) + t.slice(1).toLowerCase()}
                  </MenuItem>
                ))}
              </Select>
            </FormControl>
          </Box>

          <Box
            sx={{
              flex: { md: "0 0 150px" },
              width: { xs: "100%", md: "auto" },
            }}
          >
            <FormControl fullWidth size="small">
              <InputLabel>Action</InputLabel>
              <Select
                value={actionFilter}
                onChange={(e) =>
                  setActionFilter(
                    e.target.value as (typeof ACTION_FILTER_VALUES)[number],
                  )
                }
                label="Action"
              >
                <MenuItem value="">All Actions</MenuItem>
                {Object.values(ProposalActionEnum).map((a) => (
                  <MenuItem key={a} value={a}>
                    {a.charAt(0) + a.slice(1).toLowerCase()}
                  </MenuItem>
                ))}
              </Select>
            </FormControl>
          </Box>

          <Box
            sx={{
              flex: { md: "0 0 170px" },
              width: { xs: "100%", md: "auto" },
            }}
          >
            <FormControl fullWidth size="small">
              <InputLabel>Target Type</InputLabel>
              <Select
                value={targetTypeFilter}
                onChange={(e) =>
                  setTargetTypeFilter(
                    e.target.value as (typeof TARGET_FILTER_VALUES)[number],
                  )
                }
                label="Target Type"
              >
                <MenuItem value="">All Targets</MenuItem>
                {Object.values(TargetEntityTypeEnum).map((t) => (
                  <MenuItem key={t} value={t}>
                    {t.replace(/_/g, " ").charAt(0) +
                      t.replace(/_/g, " ").slice(1).toLowerCase()}
                  </MenuItem>
                ))}
              </Select>
            </FormControl>
          </Box>

          <Box
            sx={{
              flex: { md: "0 0 150px" },
              width: { xs: "100%", md: "auto" },
            }}
          >
            <FormControl fullWidth size="small">
              <InputLabel>Sort</InputLabel>
              <Select
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as SortOption)}
                label="Sort"
              >
                <MenuItem value="newest">Newest first</MenuItem>
                <MenuItem value="oldest">Oldest first</MenuItem>
                <MenuItem value="status">Status</MenuItem>
              </Select>
            </FormControl>
          </Box>
        </Box>
      </Paper>

      {error && (
        <Alert severity="error" sx={{ mb: 2 }}>
          {error}
        </Alert>
      )}

      <ProposalList
        proposals={sortedProposals}
        loading={loading}
        onClickProposal={handleClickProposal}
        getProposalHref={getProposalHref}
        emptyMessage={
          showFutureRevisions
            ? t("proposals.subTabs.noFutureRevisions")
            : undefined
        }
        renderStatusAdornment={renderFutureRevisionStatus}
      />

      {totalPages > 1 && (
        <Box sx={{ display: "flex", justifyContent: "center", mt: 4 }}>
          <Pagination
            count={totalPages}
            page={page}
            onChange={(_, newPage) => void setPage(newPage)}
            color="primary"
            showFirstButton
            showLastButton
          />
        </Box>
      )}
    </TabContainer>
  );
};
