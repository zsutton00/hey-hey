import { useState } from "react";
import { apiClient } from "../../../../clients";
import { extractErrorMessage } from "../../../../utils/errorUtils";

/** Records a setup attempt and sends the browser to the GitHub page the server names. */
export function useStartGitHubAppSetup(
  organizationId: string,
  projectId: string,
  integrationId?: string,
) {
  const [isStarting, setIsStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const start = async () => {
    setIsStarting(true);
    setError(null);

    try {
      const response = await apiClient.startGitHubAppSetup({
        organizationId,
        projectId,
        gitHubAppSetupStartDto: { integrationId },
      });
      window.location.assign(response.data.data!.url);
    } catch (err: unknown) {
      setError(extractErrorMessage(err) ?? String(err));
      setIsStarting(false);
    }
  };

  return { start, isStarting, error };
}
