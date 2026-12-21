import { Box, Popper } from "@mui/material";
import { useLayoutEffect, useState } from "react";

interface PreviewSize {
  width: number;
  height: number;
  scale: number;
}

/** About a third of the viewport (280-520px), never taller than 45% of it. */
function previewScale(width: number, height: number) {
  const targetWidth = Math.min(
    Math.max(window.innerWidth * 0.33, 280),
    520,
    window.innerWidth - 32,
  );
  const byWidth = targetWidth / width;
  const byHeight = (window.innerHeight * 0.45) / height;
  return Math.min(byWidth, byHeight, 1);
}

/** Copies live form values, which cloneNode keeps only as their initial attributes. */
function copyFormValues(source: Element, clone: Element) {
  const sourceFields = source.querySelectorAll("input, textarea");
  const cloneFields = clone.querySelectorAll("input, textarea");
  sourceFields.forEach((field, index) => {
    const target = cloneFields[index];
    if (field instanceof HTMLTextAreaElement) {
      target.textContent = field.value;
      return;
    }
    if (field instanceof HTMLInputElement) {
      target.setAttribute("value", field.value);
      if (field.checked) {
        target.setAttribute("checked", "");
      } else {
        target.removeAttribute("checked");
      }
    }
  });
}

/**
 * Non-interactive, scaled-down copy of a minimized modal's retained content.
 * It only observes the hidden dialog; it never moves, focuses or changes it.
 */
export function MinimizedModalPreview({
  instanceId,
  anchorEl,
  alignEnd,
}: {
  instanceId: string;
  anchorEl: HTMLElement;
  alignEnd: boolean;
}) {
  // Popper mounts its children after this component, so the host arrives via state.
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const [size, setSize] = useState<PreviewSize | null>(null);

  useLayoutEffect(() => {
    const paper = document.querySelector(
      `[data-modal-instance="${CSS.escape(instanceId)}"] .MuiDialog-paper`,
    );
    if (!paper || !host) {
      return;
    }

    const rect = paper.getBoundingClientRect();
    const clone = paper.cloneNode(true) as HTMLElement;
    copyFormValues(paper, clone);
    // Ids, test ids and field names would collide with the live dialog; a cloned
    // checked radio sharing a name would even uncheck the original.
    clone.querySelectorAll("[id], [data-testid], [name]").forEach((node) => {
      node.removeAttribute("id");
      node.removeAttribute("data-testid");
      node.removeAttribute("name");
    });
    clone.setAttribute("inert", "");
    clone.setAttribute("aria-hidden", "true");
    Object.assign(clone.style, {
      width: `${rect.width}px`,
      height: `${rect.height}px`,
      margin: "0",
      maxWidth: "none",
      maxHeight: "none",
      boxShadow: "none",
      pointerEvents: "none",
    });
    host.replaceChildren(clone);
    setSize({
      width: rect.width,
      height: rect.height,
      scale: previewScale(rect.width, rect.height),
    });
  }, [instanceId, host]);

  if (!anchorEl.isConnected) {
    return null;
  }

  return (
    <Popper
      open
      anchorEl={anchorEl}
      placement={alignEnd ? "top-end" : "top-start"}
      modifiers={[{ name: "offset", options: { offset: [0, 8] } }]}
      sx={{ zIndex: (theme) => theme.zIndex.modal - 1, pointerEvents: "none" }}
    >
      <Box
        data-testid="modal-restore-preview"
        aria-hidden
        sx={{
          width: size ? size.width * size.scale : 0,
          height: size ? size.height * size.scale : 0,
          overflow: "hidden",
          border: 1,
          borderColor: "divider",
          borderRadius: 1,
          bgcolor: "background.paper",
          boxShadow: 4,
        }}
      >
        <Box
          ref={setHost}
          sx={{
            width: size?.width,
            height: size?.height,
            transform: `scale(${size?.scale ?? 1})`,
            transformOrigin: "top left",
          }}
        />
      </Box>
    </Popper>
  );
}
