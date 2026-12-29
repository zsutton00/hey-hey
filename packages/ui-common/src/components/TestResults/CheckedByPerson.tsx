import { formatDistanceToNow } from "date-fns";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { EntityType } from "../../api";
import { useEntityNames } from "../../data/hooks/useEntityNames";

/** Who gave a person's verdict on a Test, and when. */
export const CheckedByPerson = ({
  organizationId,
  userId,
  at,
}: {
  organizationId: string;
  userId: string;
  at: string;
}) => {
  const { t } = useTranslation();
  const entities = useMemo(
    () => [{ entityId: userId, entityType: EntityType.User }],
    [userId],
  );
  const { names } = useEntityNames({ organizationId, entities });
  const name = names.get(userId);
  const when = formatDistanceToNow(new Date(at), { addSuffix: true });

  return (
    <span data-testid="test-checked-by-person" data-user-id={userId}>
      {name
        ? t("testRun.checkedByPerson", { name, when })
        : t("testRun.checkedByPersonUnnamed", { when })}
    </span>
  );
};
