import {
  useCapsuleScreenButton,
  type CapsuleScreenButton,
} from "@hey-hey/ui-common/components";

/**
 * One of a Test page's own square buttons in the Action Capsule, shown while
 * the page is. Mount only inside an Action Capsule; pass a stable onClick.
 */
export function TestScreenButton({ button }: { button: CapsuleScreenButton }) {
  useCapsuleScreenButton(button);
  return null;
}
