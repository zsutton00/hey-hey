import type { WorkItemTypeListingDto } from "@hey-hey/contracts/api";
import { ToggleButton, ToggleButtonGroup } from "@mui/material";
import React, { useState } from "react";
import { useTranslation } from "react-i18next";
import { BrowseList } from "../SearchBrowseTab";

export interface WorkType {
  key: string;
  label: string;
  summary: WorkItemTypeListingDto;
}

export interface WorkTabProps {
  organizationId: string;
  projectId: string;
  /** The task and bug types this project has, tasks first. */
  types: readonly WorkType[];
  onNavigated: () => void;
}

export const WorkTab: React.FC<WorkTabProps> = ({
  organizationId,
  projectId,
  types,
  onNavigated,
}) => {
  const { t } = useTranslation();
  const [selectedKey, setSelectedKey] = useState(types[0]?.key);
  const selected = types.find((type) => type.key === selectedKey) ?? types[0];

  return (
    <BrowseList
      organizationId={organizationId}
      projectId={projectId}
      target={{
        kind: "work-item",
        typeKey: selected.key,
        label: selected.label,
        definition: selected.summary.definition,
        includeNested: true,
      }}
      onNavigated={onNavigated}
      filterAdornment={
        <ToggleButtonGroup
          exclusive
          size="small"
          value={selected.key}
          onChange={(_event, key: string | null) => {
            if (key) {
              setSelectedKey(key);
            }
          }}
          aria-label={t("quickAccess.workType")}
          data-testid="quick-access-work-toggle"
          sx={{ flexShrink: 0 }}
        >
          {types.map((type) => (
            <ToggleButton
              key={type.key}
              value={type.key}
              sx={{
                flex: { xs: 1, sm: "none" },
                minHeight: { xs: 44, sm: 40 },
                px: 2,
                textTransform: "none",
                whiteSpace: "nowrap",
                "&.Mui-selected, &.Mui-selected:hover": {
                  bgcolor: "primary.main",
                  color: "primary.contrastText",
                },
              }}
            >
              {type.label}
            </ToggleButton>
          ))}
        </ToggleButtonGroup>
      }
    />
  );
};
