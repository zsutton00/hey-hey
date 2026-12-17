import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { isAxiosError } from "axios";
import type { PersonalSettingsResource } from "../../api";
import { platformClient } from "../../clients/serviceClients";
import { logger } from "../../utils/logger";
import { captureRequestOptions } from "../core/requestInitiator";
import { dataLayerQueryPolicy } from "../query/queryPolicy";

export interface PersonalProjectSettingIdentity {
  userId: string;
  organizationId: string;
  projectId: string;
  family: string;
}

/** Why the last save did not happen. */
export type PersonalSettingSaveError = "conflict" | "failed";

const settingKey = ({
  userId,
  organizationId,
  projectId,
  family,
}: PersonalProjectSettingIdentity) =>
  ["personalSettings", userId, organizationId, projectId, family] as const;

/**
 * One person's own setting within one project. Everything returned belongs to
 * the identity passed in: another project's value or save outcome is never
 * shown while this one loads.
 *
 * `TValue` is the family's generated value type; the server enforces its closed
 * schema on both read and write.
 */
export function usePersonalProjectSetting<TValue extends object>(
  identity: PersonalProjectSettingIdentity,
) {
  const client = useQueryClient();
  const { userId, organizationId, projectId, family } = identity;
  const queryKey = settingKey(identity);

  const query = useQuery({
    ...dataLayerQueryPolicy,
    queryKey,
    enabled: !!userId && !!organizationId && !!projectId,
    queryFn: async ({ signal }) =>
      (
        await platformClient.getProjectPersonalSettings(
          { organizationId, projectId, family },
          { ...captureRequestOptions(), signal },
        )
      ).data.data,
  });

  const mutation = useMutation({
    mutationFn: async (change: {
      identity: PersonalProjectSettingIdentity;
      read: PersonalSettingsResource;
      value: TValue;
    }) => {
      const response = await platformClient.replaceProjectPersonalSettings(
        {
          organizationId: change.identity.organizationId,
          projectId: change.identity.projectId,
          family: change.identity.family,
          personalSettingsReplacementRequest: {
            settingsFamily: change.read.settingsFamily,
            schemaVersion: change.read.schemaVersion,
            scope: change.read.scope,
            expectedPersistenceRevision: change.read.persistenceRevision,
            value: change.value,
          },
        },
        captureRequestOptions(),
      );

      return response.data.data;
    },
    onSuccess: async (saved, change) => {
      const key = settingKey(change.identity);
      await client.cancelQueries({ queryKey: key, exact: true });
      client.setQueryData(key, saved);
    },
    onError: async (error, change) => {
      logger.warn("data_hooks", "[usePersonalProjectSetting] Save failed", {
        family: change.identity.family,
        projectId: change.identity.projectId,
        status: isAxiosError(error) ? error.response?.status : undefined,
        error: error.message,
      });
      // Show what is saved now, whether or not this save reached the server.
      await client.invalidateQueries({
        queryKey: settingKey(change.identity),
        exact: true,
      });
    },
  });

  const isOwnSave =
    !!mutation.variables &&
    settingKey(mutation.variables.identity).join() === queryKey.join();

  const conflicted =
    isAxiosError(mutation.error) && mutation.error.response?.status === 409;
  const saveError: PersonalSettingSaveError | null =
    isOwnSave && mutation.isError ? (conflicted ? "conflict" : "failed") : null;

  const read = query.data;

  return {
    value: read?.value as TValue | undefined,
    isLoading: query.isPending,
    loadError: read ? null : query.error,
    reload: () => void query.refetch(),
    isSaving: isOwnSave && mutation.isPending,
    saveError,
    save: (value: TValue) => {
      if (read) {
        mutation.mutate({ identity, read, value });
      }
    },
  };
}
