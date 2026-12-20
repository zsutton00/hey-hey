import { Box, Button, Portal, SvgIcon } from "@mui/material";
import { useState } from "react";
import { useOptionalActionsCapsule } from "../ActionsCapsule/ActionsCapsuleContext";
import { useModal } from "../../contexts/ModalContext";
import { MinimizedModalPreview } from "./MinimizedModalPreview";

function RestoreButton({
  instanceId,
  label,
  alignEnd,
  onRestore,
}: {
  instanceId: string;
  label: string;
  alignEnd: boolean;
  onRestore: () => void;
}) {
  const [button, setButton] = useState<HTMLButtonElement | null>(null);
  const [previewing, setPreviewing] = useState(false);

  return (
    <>
      <Button
        ref={setButton}
        data-testid="modal-restore"
        aria-label={`Restore ${label}`}
        onClick={onRestore}
        onMouseEnter={() => setPreviewing(true)}
        onMouseLeave={() => setPreviewing(false)}
        onFocus={() => setPreviewing(true)}
        onBlur={() => setPreviewing(false)}
        variant="outlined"
        color="inherit"
        sx={{
          minHeight: 44,
          minWidth: 44,
          whiteSpace: "nowrap",
          flexShrink: 0,
          bgcolor: "background.paper",
          color: "text.primary",
          borderColor: "divider",
          "&:hover": {
            bgcolor: "background.paper",
            borderColor: "text.secondary",
          },
        }}
      >
        <Box
          component="span"
          sx={{ display: { xs: "none", sm: "inline" }, mr: 1 }}
        >
          {label}
        </Box>
        <SvgIcon sx={{ fontSize: 18, color: "primary.main" }}>
          <path
            fill="none"
            stroke="currentColor"
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth="1.5"
            d="M15.55 2.73h1.8c1.9 0 2.84 0 3.42.58c.59.59.59 1.53.59 3.42v1.8M8.97 21.28H6.73c-1.9 0-2.84 0-3.42-.58c-.59-.59-.59-1.53-.59-3.42v-2.25m11.7-5.36l5.94-5.94M9.7 14.3l-5.98 5.97"
          />
        </SvgIcon>
      </Button>
      {previewing && button && (
        <MinimizedModalPreview
          instanceId={instanceId}
          anchorEl={button}
          alignEnd={alignEnd}
        />
      )}
    </>
  );
}

export function ModalRestoreControls() {
  const modal = useModal();
  const work = modal?.modalInstances.filter((item) => item.minimized) ?? [];
  const capsule = useOptionalActionsCapsule();
  if (work.length === 0) return null;
  const left = capsule?.anchor === "bottom-left";
  return (
    <Portal>
      <Box
        data-testid="modal-restore-controls"
        aria-label="Minimized work"
        role="region"
        sx={{
          position: "fixed",
          zIndex: (theme) => theme.zIndex.modal - 1,
          bottom: capsule?.capsuleTop
            ? `clamp(96px, calc(100dvh - ${capsule.capsuleTop}px + 12px), calc(100dvh - 64px))`
            : "calc(env(safe-area-inset-bottom, 0px) + 96px)",
          ...(left
            ? { left: "max(16px, env(safe-area-inset-left, 0px))" }
            : { right: "max(16px, env(safe-area-inset-right, 0px))" }),
          maxWidth: "calc(100vw - 32px)",
          maxHeight: "40vh",
          overflow: "auto",
          alignItems: left ? "flex-start" : "flex-end",
          display: "flex",
          flexDirection: "column",
          gap: 1,
        }}
      >
        {work.map((item, index) => {
          const label =
            work.filter((entry) => entry.title === item.title).length > 1
              ? `${item.title} (${index + 1})`
              : item.title;
          return (
            <RestoreButton
              key={item.id}
              instanceId={item.id}
              label={label}
              alignEnd={!left}
              onRestore={() => modal?.openModal(item.config)}
            />
          );
        })}
      </Box>
    </Portal>
  );
}
