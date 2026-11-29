import AccountTreeOutlined from "@mui/icons-material/AccountTreeOutlined";
import type { SvgIconComponent } from "@mui/icons-material";
import ArchitectureOutlined from "@mui/icons-material/ArchitectureOutlined";
import BoltOutlined from "@mui/icons-material/BoltOutlined";
import BugReportOutlined from "@mui/icons-material/BugReportOutlined";
import CallSplitOutlined from "@mui/icons-material/CallSplitOutlined";
import ChatOutlined from "@mui/icons-material/ChatOutlined";
import FactCheckOutlined from "@mui/icons-material/FactCheckOutlined";
import ListAltOutlined from "@mui/icons-material/ListAltOutlined";
import type { SessionMethodIconKey } from "../../agents/coordination/sessionMethodRegistry";

/** The icon each mode's configured `iconKey` names, wherever modes are offered. */
export const SESSION_METHOD_ICONS: Record<
  SessionMethodIconKey,
  SvgIconComponent
> = {
  ListAlt: ListAltOutlined,
  Chat: ChatOutlined,
  Bolt: BoltOutlined,
  Architecture: ArchitectureOutlined,
  BugReport: BugReportOutlined,
  AccountTree: AccountTreeOutlined,
  CallSplit: CallSplitOutlined,
  FactCheck: FactCheckOutlined,
};
