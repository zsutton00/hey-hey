import type { AdvancedSearchModalConfig } from "@hey-hey/ui-common/context";
import { AdvancedSearch } from "@hey-hey/ui-common/components/AdvancedSearch";
import { Box, CircularProgress, Tab, Tabs } from "@mui/material";
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { useExplorerSections } from "../hooks/useExplorerSections";
import { WORK_ITEM_TYPE_KEYS } from "../types/workItemTypes";
import { ChangesTab } from "./QuickAccess/ChangesTab";
import { SessionsTab } from "./QuickAccess/SessionsTab";
import { UsageTab } from "./QuickAccess/UsageTab";
import { WorkTab } from "./QuickAccess/WorkTab";
import { SearchBrowseTab, type SearchBrowseTarget } from "./SearchBrowseTab";

const SEARCH_TAB = "search";
const SERVICES_TAB = "services";
const TYPE_TAB_PREFIX = "work-item:";
const WORK_TAB = "work";
const CHANGES_TAB = "changes";
const SESSIONS_TAB = "sessions";
const USAGE_TAB = "usage";
const WORK_TYPE_KEYS: readonly string[] = [
  WORK_ITEM_TYPE_KEYS.Standard,
  WORK_ITEM_TYPE_KEYS.Bug,
];
const EDGE_FADE_PX = 24;

const lastTabStorageKey = (projectId: string): string =>
  `search_modal_last_tab:${projectId}`;

const readLastTab = (projectId: string): string => {
  try {
    const stored = localStorage.getItem(lastTabStorageKey(projectId));
    // Tasks and bugs had a tab each before they were folded into Work.
    if (WORK_TYPE_KEYS.some((key) => stored === `${TYPE_TAB_PREFIX}${key}`)) {
      return WORK_TAB;
    }
    return stored ?? SEARCH_TAB;
  } catch (error) {
    console.error("Failed to read last Search tab from localStorage:", error);
    return SEARCH_TAB;
  }
};

const writeLastTab = (projectId: string, tab: string): void => {
  try {
    localStorage.setItem(lastTabStorageKey(projectId), tab);
  } catch (error) {
    console.error("Failed to save last Search tab to localStorage:", error);
  }
};

interface TabDescriptor {
  id: string;
  label: string;
  /** Absent on the Search tab, which stays mounted to keep its state. */
  render?: () => React.ReactNode;
}

export interface SearchModalTabsProps {
  config: Omit<AdvancedSearchModalConfig, "type" | "browseTabs">;
  projectId: string;
  onClose: () => void;
}

export const SearchModalTabs: React.FC<SearchModalTabsProps> = ({
  config,
  projectId,
  onClose,
}) => {
  const { organizationId } = config;
  const { t } = useTranslation();
  const { isReady, workItemSections, activeTypes } = useExplorerSections(
    organizationId,
    projectId,
  );
  const [selectedTab, setSelectedTab] = useState(() => readLastTab(projectId));
  const [fade, setFade] = useState({ start: false, end: false });
  const tabsContainerRef = useRef<HTMLDivElement | null>(null);

  // Type tabs come only from the resolved registry; until then only Search.
  const tabs = useMemo<TabDescriptor[]>(() => {
    const searchTab: TabDescriptor = { id: SEARCH_TAB, label: "Search" };
    if (!isReady) {
      return [searchTab];
    }

    const browseTab = (
      id: string,
      target: SearchBrowseTarget,
    ): TabDescriptor => ({
      id,
      label: target.label,
      render: () => (
        <SearchBrowseTab
          organizationId={organizationId}
          projectId={projectId}
          target={target}
          onNavigated={onClose}
        />
      ),
    });

    const typeTabs = workItemSections
      .filter(({ key }) => !WORK_TYPE_KEYS.includes(key))
      .map(({ key, label, summary }) =>
        browseTab(`${TYPE_TAB_PREFIX}${key}`, {
          kind: "work-item",
          typeKey: key,
          label,
          definition: summary.definition,
        }),
      );

    const workTypes = WORK_TYPE_KEYS.flatMap((typeKey) =>
      activeTypes.filter(({ key }) => key === typeKey),
    );

    if (workTypes.length > 0) {
      // Work takes the place of the first of the two in the sidebar, or
      // follows Features when neither has a sidebar section.
      const sidebarIndex = workItemSections.findIndex(({ key }) =>
        WORK_TYPE_KEYS.includes(key),
      );
      const featuresIndex = typeTabs.findIndex(
        ({ id }) => id === `${TYPE_TAB_PREFIX}${WORK_ITEM_TYPE_KEYS.Feature}`,
      );
      typeTabs.splice(sidebarIndex >= 0 ? sidebarIndex : featuresIndex + 1, 0, {
        id: WORK_TAB,
        label: t("quickAccess.work"),
        render: () => (
          <WorkTab
            organizationId={organizationId}
            projectId={projectId}
            types={workTypes}
            onNavigated={onClose}
          />
        ),
      });
    }

    return [
      searchTab,
      ...typeTabs,
      browseTab(SERVICES_TAB, { kind: "services", label: "Services" }),
      {
        id: CHANGES_TAB,
        label: t("quickAccess.changes"),
        render: () => (
          <ChangesTab
            organizationId={organizationId}
            projectId={projectId}
            onNavigated={onClose}
          />
        ),
      },
      {
        id: SESSIONS_TAB,
        label: t("quickAccess.sessions"),
        render: () => (
          <SessionsTab
            organizationId={organizationId}
            projectId={projectId}
            onNavigated={onClose}
          />
        ),
      },
      {
        id: USAGE_TAB,
        label: t("quickAccess.usage"),
        render: () => (
          <UsageTab organizationId={organizationId} projectId={projectId} />
        ),
      },
    ];
  }, [
    activeTypes,
    isReady,
    onClose,
    organizationId,
    projectId,
    t,
    workItemSections,
  ]);

  const activeTab = tabs.find((tab) => tab.id === selectedTab) ?? tabs[0];
  const isSearchActive = activeTab.id === SEARCH_TAB;

  const updateFade = useCallback(() => {
    const scroller =
      tabsContainerRef.current?.querySelector<HTMLElement>(".MuiTabs-scroller");
    if (!scroller) {
      return;
    }
    const maxScroll = scroller.scrollWidth - scroller.clientWidth;
    setFade({
      start: scroller.scrollLeft > 1,
      end: scroller.scrollLeft < maxScroll - 1,
    });
  }, []);

  useEffect(() => {
    const scroller =
      tabsContainerRef.current?.querySelector<HTMLElement>(".MuiTabs-scroller");
    if (!scroller) {
      return undefined;
    }
    updateFade();
    scroller.addEventListener("scroll", updateFade);
    const observer =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(updateFade);
    observer?.observe(scroller);
    return () => {
      scroller.removeEventListener("scroll", updateFade);
      observer?.disconnect();
    };
  }, [tabs, updateFade]);

  const handleTabChange = (_event: React.SyntheticEvent, tabId: string) => {
    setSelectedTab(tabId);
    writeLastTab(projectId, tabId);
  };

  const fadeMask = `linear-gradient(to right, ${
    fade.start ? "transparent" : "black"
  } 0, black ${fade.start ? EDGE_FADE_PX : 0}px, black calc(100% - ${
    fade.end ? EDGE_FADE_PX : 0
  }px), ${fade.end ? "transparent" : "black"} 100%)`;

  return (
    <Box
      sx={{ display: "flex", flexDirection: "column", height: "100%" }}
      data-testid="search-modal-tabs"
    >
      <Box
        ref={tabsContainerRef}
        sx={{
          display: "flex",
          alignItems: "center",
          borderBottom: 1,
          borderColor: "divider",
          px: 1,
        }}
      >
        <Tabs
          value={activeTab.id}
          onChange={handleTabChange}
          variant="scrollable"
          scrollButtons={false}
          aria-label="Search sections"
          sx={{
            minWidth: 0,
            flex: 1,
            minHeight: 44,
            "& .MuiTabs-scroller": {
              maskImage: fadeMask,
              WebkitMaskImage: fadeMask,
            },
          }}
        >
          {tabs.map((tab) => (
            <Tab
              key={tab.id}
              value={tab.id}
              label={tab.label}
              data-testid="search-modal-tab"
              data-tab-id={tab.id}
              sx={{
                minHeight: 44,
                minWidth: 44,
                textTransform: "none",
                whiteSpace: "nowrap",
                flexShrink: 0,
              }}
            />
          ))}
        </Tabs>
        {!isReady && (
          <CircularProgress
            size={16}
            sx={{ ml: 1, flexShrink: 0 }}
            aria-label="Loading sections"
            data-testid="search-modal-tabs-loading"
          />
        )}
      </Box>

      <Box
        sx={{
          flex: 1,
          minHeight: 0,
          display: isSearchActive ? "block" : "none",
        }}
      >
        <AdvancedSearch {...config} projectId={projectId} onClose={onClose} />
      </Box>

      {!isSearchActive && (
        <Box
          key={activeTab.id}
          sx={{
            flex: 1,
            minHeight: 0,
            display: "flex",
            flexDirection: "column",
            p: 2,
          }}
        >
          {activeTab.render?.()}
        </Box>
      )}
    </Box>
  );
};
