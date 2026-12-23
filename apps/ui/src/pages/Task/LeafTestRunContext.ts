import { createContext, useContext } from "react";
import type { LeafTestRunState } from "@hey-hey/ui-common/components";

/**
 * A leaf Test page's run state, shared by its header, capsule, dialog, Test
 * tab and Runs tab. Absent on every other page and in the help demo.
 */
export const LeafTestRunContext = createContext<LeafTestRunState | null>(null);

export const useLeafTestRunContext = (): LeafTestRunState | null =>
  useContext(LeafTestRunContext);
