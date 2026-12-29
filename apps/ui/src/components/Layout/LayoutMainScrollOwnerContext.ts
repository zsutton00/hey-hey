import type { ResponsiveStyleValue } from "@mui/system";
import { createContext, useContext, type RefObject } from "react";

export interface LayoutMainScrollOwner {
  mainContentRef: RefObject<HTMLElement | null>;
  /** Height the pinned header hides at the top of a project page. */
  coveredTop: () => number;
  taskContextStickyTop: ResponsiveStyleValue<number | string>;
}

export const LayoutMainScrollOwnerContext =
  createContext<LayoutMainScrollOwner | null>(null);

export const useLayoutMainScrollOwner = (): LayoutMainScrollOwner | null =>
  useContext(LayoutMainScrollOwnerContext);
