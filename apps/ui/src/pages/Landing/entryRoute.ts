import { isLocalDeployment } from "../../components/Homepage/landingRuntimeConfig";

export function isStandaloneLanding(location: {
  pathname: string;
  search: string;
}) {
  return (
    !isLocalDeployment() &&
    location.pathname === "/" &&
    !new URLSearchParams(location.search).get("welcome")
  );
}
