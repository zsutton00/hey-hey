import { Box, CssBaseline, ThemeProvider } from "@mui/material";
import { useLayoutEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { I18nextProvider } from "react-i18next";
import { MessageStatus, MessageType } from "../../src/api";
import {
  toOpenApiMessageId,
  toOpenApiProjectId,
} from "../../src/clients/contractIdentifierAdapters";
import { NewMessagesButton } from "../../src/components/Conversation/Components/NewMessagesButton";
import { useConversationScrolling } from "../../src/components/Conversation/hooks/useConversationScrolling";
import { createHeyTheme } from "../../src/contexts/ThemeContext";
import i18n from "../../src/i18n";
import type { ConversationMessage } from "../../src/types/conversation";
import {
  runNativeScrollChecks,
  runReloadCheck,
  runReturnChecks,
} from "./conversation-scroll-checks";

const HEADER_HEIGHT = 48;
const theme = createHeyTheme(
  new URLSearchParams(location.search).get("mode") === "dark"
    ? "dark"
    : "light",
);

const message = (id: string): ConversationMessage => ({
  message: {
    id: toOpenApiMessageId(id),
    conversationId: "browser-conversation",
    projectId: toOpenApiProjectId("browser-project"),
    type: MessageType.System,
    status: MessageStatus.Completed,
    data: { type: "QUESTIONS" },
    createdAt: "2026-10-01T00:00:00Z",
    awaitingResponse: false,
    responses: [],
  },
  state: "completed",
  canEdit: false,
});

/** What the page shows; checks change it between and during visits. */
export interface FixtureState {
  open: boolean;
  conversationId: string;
  ids: string[];
  refreshed: boolean;
  /** The last of these messages holds a report that may load late. */
  reportId: string;
  reportLoaded: boolean;
  /** Height of the block above the findings inside the report. */
  assessmentHeight: number;
  shortIds: string[];
  expanded: boolean;
  revealLatestOnOpen: boolean;
}

const initialState: FixtureState = {
  open: true,
  conversationId: "browser-conversation",
  ids: Array.from({ length: 12 }, (_, index) => String(index)),
  refreshed: true,
  reportId: "5",
  reportLoaded: true,
  assessmentHeight: 300,
  shortIds: [],
  expanded: false,
  revealLatestOnOpen: true,
};

const Report = ({ assessmentHeight }: { assessmentHeight: number }) => (
  <div style={{ display: "inline-flex", flexDirection: "column" }}>
    <div style={{ height: assessmentHeight }}>Assessment</div>
    {Array.from({ length: 6 }, (_, finding) => (
      <section key={finding} data-finding={finding}>
        <h3>Finding {finding}</h3>
        {Array.from({ length: 6 }, (_, line) => (
          <p key={line}>
            Finding {finding}, line {line}
          </p>
        ))}
      </section>
    ))}
  </div>
);

const Messages = ({ state }: { state: FixtureState }) =>
  state.ids.map((id) => (
    <article
      key={id}
      data-message-id={id}
      style={{
        padding: 16,
        minHeight: id === "2" && state.expanded ? 1000 : undefined,
      }}
    >
      <h2>Message {id}</h2>
      {id === state.reportId ? (
        state.reportLoaded ? (
          <Report assessmentHeight={state.assessmentHeight} />
        ) : (
          <span>Loading report</span>
        )
      ) : (
        Array.from(
          { length: state.shortIds.includes(id) ? 1 : 8 },
          (_, index) => (
            <p key={index}>
              Stable reading line {id}.{index}
            </p>
          ),
        )
      )}
    </article>
  ));

/** Mirrors the layout: a `<main>` that is replaced and reset on every visit. */
const Page = ({ state }: { state: FixtureState }) => {
  const ownerRef = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (ownerRef.current) {
      ownerRef.current.scrollTop = 0;
    }
  }, []);

  return (
    <main
      ref={ownerRef}
      id="owner"
      style={{ height: 600, overflowY: "auto", border: "2px solid black" }}
    >
      <header
        style={{
          position: "sticky",
          top: 0,
          height: HEADER_HEIGHT,
          background: "silver",
          zIndex: 2,
        }}
      >
        Pinned header
      </header>
      <Conversation state={state} ownerRef={ownerRef} />
    </main>
  );
};

const Conversation = ({
  state,
  ownerRef,
}: {
  state: FixtureState;
  ownerRef: React.RefObject<HTMLElement | null>;
}) => {
  const { initialScrollReady, hasNewMessagesBelow, showNewMessages } =
    useConversationScrolling({
      scrollPolicy: {
        mode: "owned",
        ownerRef,
        coveredTop: () => HEADER_HEIGHT,
        revealLatestOnOpen: state.revealLatestOnOpen,
      },
      conversationTimeline: state.ids.map(message),
      conversationId: state.conversationId,
      messagesRefreshed: state.refreshed,
    });

  return (
    <Box sx={{ overflowX: "clip" }}>
      <div
        id="timeline"
        data-ready={initialScrollReady}
        style={{ visibility: initialScrollReady ? "visible" : "hidden" }}
      >
        <Messages state={state} />
        {hasNewMessagesBelow && <NewMessagesButton onClick={showNewMessages} />}
      </div>
      <div style={{ height: 160 }}>Composer</div>
    </Box>
  );
};

function ScrollFixture() {
  const [state, setState] = useState(initialState);
  const [results, setResults] = useState("");
  const change = (update: Partial<FixtureState>) =>
    flushSync(() => setState((previous) => ({ ...previous, ...update })));
  window.conversationFixture = { change, reset: () => change(initialState) };

  const run = (check: () => Promise<unknown>) => () =>
    void check().then(
      (result) => setResults(JSON.stringify(result, null, 2)),
      (error) =>
        setResults(error instanceof Error ? error.message : String(error)),
    );

  return (
    <>
      <button id="hydrate" onClick={() => change({ expanded: true })}>
        Hydrate above viewport
      </button>
      <button id="approve" onClick={() => change({ expanded: false })}>
        Shrink approved content
      </button>
      <button
        id="prepend"
        onClick={() =>
          change({ ids: [`older-${state.ids.length}`, ...state.ids] })
        }
      >
        Load older history
      </button>
      <button id="verify" onClick={run(runNativeScrollChecks)}>
        Verify native anchoring
      </button>
      <button id="verify-return" onClick={run(runReturnChecks)}>
        Verify opening and returning
      </button>
      <button id="verify-reload" onClick={run(runReloadCheck)}>
        Verify reload (press again after the page reloads)
      </button>
      {state.open && <Page state={state} />}
      <pre id="results">{results}</pre>
    </>
  );
}

declare global {
  interface Window {
    conversationFixture: {
      change: (update: Partial<FixtureState>) => void;
      reset: () => void;
    };
  }
}

createRoot(document.getElementById("root")!).render(
  <I18nextProvider i18n={i18n}>
    <ThemeProvider theme={theme}>
      <CssBaseline />
      <ScrollFixture />
    </ThemeProvider>
  </I18nextProvider>,
);
