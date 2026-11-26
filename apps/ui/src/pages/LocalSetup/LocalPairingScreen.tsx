import { useTranslation } from "react-i18next";
import {
  ControllerDeviceGrantCadence,
  LocalCodingAgentAvailability,
  type LocalCodingAgentDetectionDto,
} from "@hey-hey/ui-common/api";

export interface TechnicalDetail {
  label: string;
  value: string;
}

interface LocalPairingScreenProps {
  computerName: string;
  /** Null when the CLI's report did not reach this page. */
  agents: LocalCodingAgentDetectionDto | null;
  technicalDetails: ReadonlyArray<TechnicalDetail>;
  /** The enrollment is prepared in the background; the ceremony needs it. */
  ready: boolean;
  busy: boolean;
  retryMessage: string | null;
  /** How long this browser may drive this computer once the passkey is approved. */
  cadence: ControllerDeviceGrantCadence;
  onCadenceChange: (cadence: ControllerDeviceGrantCadence) => void;
  onCreatePasskey: () => void;
  onCancel: () => void;
  /** Only true when the deployment lets this passkey double as the sign-in passkey. */
  sharedPasskeysAllowed?: boolean;
  /** This computer was set up before: the button asks for the existing passkey. */
  returning?: boolean;
  desktop?: boolean;
  /**
   * False when the terminal confirms this pairing: the passkey then grants no
   * time-boxed access, so no duration is asked for.
   */
  grantsAccess?: boolean;
  /** The Repair explanation and action, when the existing passkey can't be used here. */
  repair?: React.ReactNode;
}

const DURATION_OPTIONS = [
  ControllerDeviceGrantCadence.OneDay,
  ControllerDeviceGrantCadence.OneWeek,
  ControllerDeviceGrantCadence.OneMonth,
  ControllerDeviceGrantCadence.UntilRevoked,
] as const;

const DURATION_KEYS = {
  [ControllerDeviceGrantCadence.OneDay]: "localSetup.pairing.duration.ONE_DAY",
  [ControllerDeviceGrantCadence.OneWeek]:
    "localSetup.pairing.duration.ONE_WEEK",
  [ControllerDeviceGrantCadence.OneMonth]:
    "localSetup.pairing.duration.ONE_MONTH",
  [ControllerDeviceGrantCadence.UntilRevoked]:
    "localSetup.pairing.duration.UNTIL_REVOKED",
} as const satisfies Record<(typeof DURATION_OPTIONS)[number], string>;

const AGENT_KEYS = ["claude", "codex", "opencode", "antigravity"] as const;

const AVAILABILITY_KEYS = {
  [LocalCodingAgentAvailability.Installed]:
    "localSetup.pairing.agents.installed",
  [LocalCodingAgentAvailability.NotFound]: "localSetup.pairing.agents.notFound",
  [LocalCodingAgentAvailability.CheckFailed]:
    "localSetup.pairing.agents.checkFailed",
} as const satisfies Record<LocalCodingAgentAvailability, string>;

const AGENT_NAME_KEYS = {
  claude: "localSetup.pairing.agents.claude",
  codex: "localSetup.pairing.agents.codex",
  opencode: "localSetup.pairing.agents.opencode",
  antigravity: "localSetup.pairing.agents.antigravity",
} as const satisfies Record<(typeof AGENT_KEYS)[number], string>;

/** The single first-time pairing screen: what the passkey is for, then one button. */
export function LocalPairingScreen({
  computerName,
  agents,
  technicalDetails,
  ready,
  busy,
  retryMessage,
  cadence,
  onCadenceChange,
  onCreatePasskey,
  onCancel,
  sharedPasskeysAllowed = false,
  returning = false,
  desktop = false,
  grantsAccess = true,
  repair = null,
}: LocalPairingScreenProps): React.JSX.Element {
  const { t } = useTranslation();
  const noneFound =
    agents !== null &&
    AGENT_KEYS.every(
      (key) => agents[key] !== LocalCodingAgentAvailability.Installed,
    );

  return (
    <div className="local-pairing" data-testid="local-pairing-screen">
      <section aria-labelledby="local-pairing-agents-heading">
        <h3 id="local-pairing-agents-heading">
          {t("localSetup.pairing.agents.heading")}
        </h3>
        {agents === null ? (
          <p data-testid="local-pairing-agents-unreported">
            {t(
              desktop
                ? "desktopBridge.agentsUnavailable"
                : "localSetup.pairing.agents.unreported",
            )}
          </p>
        ) : (
          <ul data-testid="local-pairing-agents">
            {AGENT_KEYS.map((key) => {
              const availability = agents[key];
              if (availability === undefined) {
                return null;
              }

              return (
                <li key={key} data-testid={`local-pairing-agent-${key}`}>
                  {t(AGENT_NAME_KEYS[key])}
                  <span
                    className={
                      availability === LocalCodingAgentAvailability.Installed
                        ? "local-pairing__available"
                        : "local-pairing__unavailable"
                    }
                  >
                    {t(AVAILABILITY_KEYS[availability])}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
        {noneFound ? (
          <p role="status" data-testid="local-pairing-none-found">
            {t(
              desktop
                ? "desktopBridge.agentsNoneFound"
                : "localSetup.pairing.agents.noneFound",
            )}
          </p>
        ) : null}
      </section>

      <p className="local-pairing__privacy" data-testid="local-pairing-privacy">
        {t("localSetup.pairing.privacy")}
      </p>

      <p
        className="local-pairing__computer"
        data-testid="local-pairing-computer"
      >
        <span>{t("localSetup.pairing.computer")}</span>
        <strong>{computerName}</strong>
      </p>

      {returning ? (
        <p role="status" data-testid="local-pairing-returning">
          {t("localSetup.pairing.returning.note")}
        </p>
      ) : null}

      {grantsAccess ? (
        <fieldset data-testid="local-pairing-duration" disabled={busy}>
          <legend>{t("localSetup.pairing.duration.heading")}</legend>
          {DURATION_OPTIONS.map((option) => (
            <label key={option}>
              <input
                type="radio"
                name="local-pairing-duration"
                value={option}
                data-testid={`local-pairing-duration-${option}`}
                checked={cadence === option}
                onChange={() => onCadenceChange(option)}
              />
              {t(DURATION_KEYS[option])}
            </label>
          ))}
          <p data-testid="local-pairing-permission">
            {t("localSetup.pairing.duration.permission")}
          </p>
        </fieldset>
      ) : (
        <p data-testid="local-pairing-terminal-confirmation">
          {t(
            desktop
              ? "desktopBridge.confirm"
              : "localSetup.pairing.terminalConfirmation",
          )}
        </p>
      )}

      {sharedPasskeysAllowed ? (
        <p
          className="local-pairing__signin"
          data-testid="local-pairing-signin-note"
        >
          {t("localSetup.pairing.signInNote")}
        </p>
      ) : null}

      <details data-testid="local-pairing-technical">
        <summary>{t("localSetup.pairing.technical.heading")}</summary>
        <dl>
          {technicalDetails.map(({ label, value }) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      </details>

      {retryMessage ? (
        <p role="alert" data-testid="local-pairing-retry">
          {retryMessage}
        </p>
      ) : null}

      {repair}

      <div className="local-pairing__actions">
        <button
          className="local-pairing__cancel"
          data-testid="local-pairing-cancel"
          onClick={onCancel}
        >
          {t("localSetup.pairing.cancel")}
        </button>
        <button
          data-testid="local-pairing-create-passkey"
          disabled={!ready || busy}
          onClick={onCreatePasskey}
        >
          {!ready
            ? t("localSetup.pairing.preparing")
            : returning
              ? t("localSetup.pairing.returning.usePasskey")
              : retryMessage
                ? t("localSetup.pairing.tryAgain")
                : t("localSetup.pairing.createPasskey")}
        </button>
      </div>
      <p data-testid="local-pairing-signin-note">
        {t("localSetup.pairing.signInNote")}
      </p>
    </div>
  );
}
