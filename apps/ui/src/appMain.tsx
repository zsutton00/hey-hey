import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ThemeProvider } from "@hey-hey/ui-common/context";
import i18n from "@hey-hey/ui-common/i18n";
import { onAuthChange } from "@hey-hey/ui-common/services";
import { I18nextProvider } from "react-i18next";

import "./index.css";
import App from "./App.tsx";
import { DeploymentImageUploads } from "./localImageUploads";
import { rememberSignIn } from "./pages/Landing/signInMemory";

// Registered before the app renders, so the first session restore is seen.
onAuthChange(rememberSignIn);

async function bootstrap() {
  if (import.meta.env.DEV) {
    await import("./wdyr");
  }

  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <I18nextProvider i18n={i18n}>
        <ThemeProvider>
          <DeploymentImageUploads>
            <App />
          </DeploymentImageUploads>
        </ThemeProvider>
      </I18nextProvider>
    </StrictMode>,
  );
}

void bootstrap();
