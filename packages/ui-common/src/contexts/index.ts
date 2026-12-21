export * from "./AnimatedDndContext";
export * from "./AuthContext";
export * from "./CanonicalPageContext";
export * from "./DebugContext";
export * from "./DndContext";
export * from "./EntityActivationContext";
export * from "./ImageUploadPolicyContext";
export * from "./PreviewHostContext";
export * from "./OpenItemLocatorContext";
export * from "./ModalContext";
export * from "./ModalService";
export * from "./OrganizationContext";
export * from "./ThemeContext";
export * from "./TrackingContext";
export * from "./WalkthroughContext";
export * from "./WebSocketContext";
export * from "./DesignDocCollabContext";
export * from "./PathServiceContext";
export * from "./ProjectContext";
export * from "./types/modalTypes";

// Export ThemeProvider alias for backward compatibility
export { HeyThemeProvider as ThemeProvider } from "./ThemeContext";

export { createUiDomain } from "../state/createUiDomain";
export type {
  PersistentModalRequest,
  DiscussOpeningRequest,
  CommitOpeningRequest,
} from "./types/persistentModalRequest";
export { copyPersistentModalRequest } from "./types/persistentModalRequest";
export { createOpenItemEntity } from "../types/openItems";
